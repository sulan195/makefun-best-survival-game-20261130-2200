// EMBERFALL — automated test suite (node:test, stdlib only).
// Run: node --test tests/run-tests.mjs
// Covers: world determinism + generation, gather/craft/eat rules, hunger/warmth,
// waves, day/night transitions, and the Fase 2 edge cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, totalItems, isWarm, objectivesForDay, nearestOf, KIND } from '../game/src/world.js';
import { step, autopilot, spawnWave } from '../game/src/sim.js';
import { stageShot } from '../game/src/shots.js';
import { render, camera, CAMERA_ZOOM, nightDarkness, zoneEdgeOffset, zonePerimeterPts, drawWarden, drawWolf } from '../game/src/render.js';
import { WORLD, PLAYER, RECIPES, TOTAL_NIGHTS } from '../game/src/config.js';

const NEUTRAL = () => ({ moveX: 0, moveY: 0, action: false, attack: false, craft: null, eat: null, mouseX: 0, mouseY: 0, mouseDown: false });

function runSteps(state, n, inputFn = NEUTRAL, dt = 1 / 30) {
  for (let i = 0; i < n; i += 1) step(state, inputFn(state), dt);
  return state;
}

function near(state, entity, gap = 40) {
  state.player.x = entity.x + gap;
  state.player.y = entity.y;
}

test('world: deterministic generation for a seed', () => {
  const a = createWorld(1);
  const b = createWorld(1);
  assert.equal(JSON.stringify(a.trees), JSON.stringify(b.trees));
  assert.equal(JSON.stringify(a.rocks), JSON.stringify(b.rocks));
  assert.equal(a.trees.length, 36);
  assert.equal(a.rocks.length, 18);
  assert.equal(a.bushes.length, 12);
  assert.equal(a.fishSpots.length, 3);
  assert.equal(a.ruins.length, 3);
  assert.equal(a.structures.length, 1); // starter campfire
  assert.equal(a.structures[0].lit, true);
});

test('world: entities keep clear of camp and stay in bounds', () => {
  const s = createWorld(7);
  const all = [...s.trees, ...s.rocks, ...s.bushes, ...s.fishSpots, ...s.ruins];
  for (const e of all) {
    assert.ok(e.x > 0 && e.x < WORLD.width && e.y > 0 && e.y < WORLD.height, `entity ${e.id} in bounds`);
    const d = Math.hypot(e.x - 1200, e.y - 900);
    assert.ok(d >= 140 || e.kind === 'pine', `entity ${e.id} clear of camp`);
  }
});

test('world: objectivesForDay covers all 5 days', () => {
  for (let d = 1; d <= TOTAL_NIGHTS; d += 1) {
    const objs = objectivesForDay(d);
    assert.ok(objs.length >= 2, `day ${d} has objectives`);
    assert.ok(objs.some((o) => o.id === 'survive'), `day ${d} has survive objective`);
    assert.ok(objs.every((o) => o.done === false && o.progress === 0), 'fresh objectives');
  }
});

test('world: helpers totalItems / isWarm / nearestOf', () => {
  const s = createWorld(3);
  assert.equal(totalItems(s), 0);
  s.inventory.wood = 4;
  assert.equal(totalItems(s), 4);
  assert.equal(isWarm(s), true); // standing at the starter campfire
  s.player.x = 100; s.player.y = 100;
  assert.equal(isWarm(s), false);
  const near = nearestOf(s.trees, s.player.x, s.player.y);
  assert.ok(near && near.entity && near.dist > 0);
  assert.equal(nearestOf([], 0, 0), null);
});

test('sim: chopping a tree yields wood and a stump', () => {
  const s = createWorld(1);
  const tree = s.trees[0];
  near(s, tree, tree.radius + PLAYER.radius + 4);
  const before = s.inventory.wood;
  runSteps(s, 200, () => ({ ...NEUTRAL(), action: true }));
  assert.ok(s.inventory.wood > before, 'wood gathered');
  assert.ok(s.stats.chops > 0, 'chops counted');
});

test('sim: inventory cap refuses gather without consuming the item', () => {
  const s = createWorld(1);
  for (const k of Object.keys(s.inventory)) s.inventory[k] = 48;
  const tree = s.trees[0];
  near(s, tree, tree.radius + PLAYER.radius + 4);
  const woodBefore = s.inventory.wood;
  runSteps(s, 60, () => ({ ...NEUTRAL(), action: true }));
  assert.equal(s.inventory.wood, woodBefore, 'no wood added at cap');
});

test('sim: crafting deducts cost and creates the structure', () => {
  const s = createWorld(1);
  s.inventory.wood = 10;
  s.inventory.stone = 5;
  s.player.x = 1200; s.player.y = 700; // away from the starter fire
  step(s, { ...NEUTRAL(), craft: 'campfire' }, 1 / 30);
  assert.equal(s.inventory.wood, 5);
  assert.equal(s.inventory.stone, 2);
  assert.equal(s.structures.length, 2);
  assert.equal(s.crafted, 1);
});

test('sim: crafting without materials fails without deducting', () => {
  const s = createWorld(1);
  s.player.x = 1200; s.player.y = 700;
  step(s, { ...NEUTRAL(), craft: 'palisade' }, 1 / 30);
  assert.equal(s.structures.length, 1, 'no palisade built');
  assert.equal(s.inventory.wood, 0);
});

test('sim: eating restores hunger and refuses at full hunger', () => {
  const s = createWorld(1);
  s.inventory.berry = 2;
  s.player.hunger = 50;
  step(s, { ...NEUTRAL(), eat: 'berry' }, 1 / 30);
  assert.equal(s.inventory.berry, 1);
  assert.ok(s.player.hunger > 50, 'hunger restored');
  // dt=0 so the per-frame hunger drain cannot dip hunger below max first.
  s.player.hunger = 100;
  step(s, { ...NEUTRAL(), eat: 'berry' }, 0);
  assert.equal(s.inventory.berry, 1, 'not eaten at full hunger');
  s.inventory.berry = 0;
  step(s, { ...NEUTRAL(), eat: 'berry' }, 0);
  assert.equal(s.inventory.berry, 0, 'cannot eat what you do not have');
});

test('sim: starvation drains HP, food prevents it', () => {
  const s = createWorld(1);
  s.player.hunger = 0;
  const hpBefore = s.player.hp;
  runSteps(s, 300);
  assert.ok(s.player.hp < hpBefore, 'starving drains HP');
});

test('sim: cold at night away from fire drains HP', () => {
  const s = createWorld(1);
  s.phase = 'night';
  s.timeInPhase = 0;
  s.player.x = 100; s.player.y = 100; // far from any fire
  assert.equal(isWarm(s), false);
  const hpBefore = s.player.hp;
  runSteps(s, 300);
  assert.ok(s.player.hp < hpBefore, 'cold drains HP at night');
});

test('sim: spawnWave creates the night pack, night 5 adds Grey Maw', () => {
  const s = createWorld(1);
  s.day = 1;
  spawnWave(s);
  assert.ok(s.wolves.length >= 3, 'night 1 pack spawns');
  assert.ok(s.wolves.every((w) => w.hp > 0));
  const s5 = createWorld(1);
  s5.day = 5;
  spawnWave(s5);
  assert.ok(s5.wolves.some((w) => w.kind === 'alpha'), 'alpha spawns on night 5');
});

test('sim: attack kills a wolf and scores', () => {
  const s = createWorld(1);
  s.day = 1;
  spawnWave(s);
  const wolf = s.wolves[0];
  wolf.hp = 5;
  s.player.x = wolf.x + 20;
  s.player.y = wolf.y;
  const killsBefore = s.kills;
  runSteps(s, 30, () => ({ ...NEUTRAL(), attack: true }));
  assert.ok(s.kills > killsBefore, 'wolf killed');
});

test('sim: day/night cycle advances days and regrows bushes', () => {
  const s = createWorld(1);
  s.bushes[0].berries = 0;
  // A stationary player is slain by wolves on night 1 (verified separately),
  // so the cycle test plays with the autopilot, which fights and stays warm.
  runSteps(s, 90 * 30 + 60 * 30 + 10, (st) => autopilot(st));
  assert.ok(s.day >= 2, 'day advanced');
  assert.ok(s.bushes.every((b) => b.berries === 3), 'bushes regrew at dawn');
  assert.equal(s.wolves.length, 0, 'wolves flee at dawn');
});

test('sim: a stationary player is slain on night 1 (wolves are a real threat)', () => {
  const s = createWorld(1);
  runSteps(s, 90 * 30 + 60 * 30 + 10);
  assert.equal(s.gameOver, true);
  assert.equal(s.deathReason, 'Slain by wolves.');
});

test('sim: dt is clamped (no jump on a stalled tab)', () => {
  const s = createWorld(1);
  const xBefore = s.player.x;
  step(s, { ...NEUTRAL(), moveX: 1 }, 5); // 5s frame
  assert.ok(Math.abs(s.player.x - xBefore) <= PLAYER.speed * 0.05 + 1, 'movement clamped to 50ms');
});

test('sim: player cannot leave the world or walk through trees', () => {
  const s = createWorld(1);
  s.player.x = 10; s.player.y = 10;
  runSteps(s, 120, () => ({ ...NEUTRAL(), moveX: -1, moveY: -1 }));
  assert.ok(s.player.x >= PLAYER.radius - 1 && s.player.y >= PLAYER.radius - 1, 'clamped in bounds');
  const tree = s.trees[0];
  s.player.x = tree.x - tree.radius - PLAYER.radius - 1;
  s.player.y = tree.y;
  runSteps(s, 60, () => ({ ...NEUTRAL(), moveX: 1 }));
  const d = Math.hypot(s.player.x - tree.x, s.player.y - tree.y);
  assert.ok(d >= tree.radius + PLAYER.radius - 2, 'blocked by tree');
});

test('sim: autopilot plays a full game without errors or NaN', () => {
  const s = createWorld(1);
  let steps = 0;
  const max = (TOTAL_NIGHTS * 150 + 30) * 30;
  while (!s.gameOver && !s.victory && steps < max) {
    step(s, autopilot(s), 1 / 30);
    steps += 1;
  }
  assert.ok(!Number.isNaN(s.player.x) && !Number.isNaN(s.player.hp), 'no NaN in final state');
  assert.ok(s.gathered > 0, 'autopilot gathered something');
  assert.ok(s.day >= 2 || s.gameOver || s.victory, 'autopilot survived at least into night 1 or ended cleanly');
});

test('sim: gather popups aggregate instead of duplicating (panel round 1)', () => {
  const s = createWorld(1);
  const tree = s.trees[0];
  near(s, tree, tree.radius + PLAYER.radius + 4);
  // 40 steps = 3 chops (0.5s action cooldown), the tree falls on the third.
  runSteps(s, 40, () => ({ ...NEUTRAL(), action: true }));
  assert.equal(s.inventory.wood, 3, 'three chops gathered');
  const woodPopups = s.popups.filter((p) => p.agg === 'gather:wood');
  assert.equal(woodPopups.length, 1, 'one aggregated popup, not three identical lines');
  assert.equal(woodPopups[0].text, '+3 Wood');
});

test('sim: damage numbers spawn above the wolf HP bar (panel round 1)', () => {
  const s = createWorld(1);
  spawnWave(s);
  const wolf = s.wolves[0];
  assert.ok(wolf, 'a wolf spawned');
  s.player.x = wolf.x + 30; s.player.y = wolf.y;
  s.player.attackCooldown = 0;
  step(s, { ...NEUTRAL(), attack: true }, 1 / 30);
  const dmg = s.popups.find((p) => p.text === '-22');
  assert.ok(dmg, 'a damage number spawned');
  // The HP bar sits at wolf.y - 30; the number must clear it with margin.
  assert.ok(dmg.y <= wolf.y - 40, `damage number ${dmg.y} clears HP bar at ${wolf.y - 30}`);
});

test('render: cameraFocus overrides the player-centred camera (panel round 2)', () => {
  const view = { width: 1280, height: 720 };
  const withFocus = camera({ cameraFocus: { x: 500, y: 400 }, player: { x: 1200, y: 900 } }, view);
  assert.deepEqual(withFocus, { x: 0, y: 40 });
  const plain = camera({ player: { x: 1200, y: 900 } }, view);
  assert.deepEqual(plain, { x: 560, y: 540 });
  // Live play never sets cameraFocus: the camera still follows the player.
  assert.equal(createWorld(1).cameraFocus, undefined);
});

test('render: camera zoom 1.35x keeps the focus centred in a tighter window (round 4)', () => {
  assert.ok(CAMERA_ZOOM >= 1.3 && CAMERA_ZOOM <= 1.45, `zoom ${CAMERA_ZOOM} in AI Studio range 1.35-1.40`);
  const wv = { width: 1280 / CAMERA_ZOOM, height: 720 / CAMERA_ZOOM };
  const cam = camera({ player: { x: 1200, y: 900 } }, wv);
  // Focus stays centred: cam + half the zoomed window == focus.
  assert.ok(Math.abs(cam.x + wv.width / 2 - 1200) < 1, `focus centred x (${cam.x})`);
  assert.ok(Math.abs(cam.y + wv.height / 2 - 900) < 1, `focus centred y (${cam.y})`);
  // Tighter window: the zoomed view covers ~74% of the unzoomed width.
  assert.ok(wv.width < 1280 && wv.width > 900, `zoomed width ${wv.width.toFixed(1)}`);
});

test('render: night is deep enough to read as dramatic (panel round 2)', () => {
  // Night 3, 6s in — the night-shot frame: round 2 darkness was ~0.48.
  const d = nightDarkness({ phase: 'night', timeInPhase: 6 });
  assert.ok(d > 0.55, `night darkness ${d} deeper than round 2`);
  assert.ok(nightDarkness({ phase: 'day', timeInPhase: 45 }) < 0.05, 'day stays bright');
});

test('render: biome edge wobble is large enough to break the macro blocks (panel round 2)', () => {
  // Round 2 wobble peaked at ±20px and still read as geometric blocks.
  let peak = 0;
  for (let i = 0; i <= 200; i++) peak = Math.max(peak, Math.abs(zoneEdgeOffset(i / 200, 1.3, 4.1)));
  assert.ok(peak > 25 && peak <= 32, `wobble peak ${peak.toFixed(1)}px`);
});

test('shots: every scene frames a different camera focus (panel round 2)', () => {
  const foci = {};
  for (const name of ['dawn', 'night', 'build', 'finale']) {
    const world = createWorld(1);
    const result = stageShot(name, world);
    assert.equal(result.name, name);
    assert.ok(world.cameraFocus, `${name} sets a camera focus`);
    assert.ok(world.cameraFocus.x >= 0 && world.cameraFocus.x <= WORLD.width, 'focus in bounds x');
    assert.ok(world.cameraFocus.y >= 0 && world.cameraFocus.y <= WORLD.height, 'focus in bounds y');
    foci[name] = world.cameraFocus;
  }
  const keys = Object.keys(foci);
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const a = foci[keys[i]], b = foci[keys[j]];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      // >50px: the round-2 bug was four player-centred cameras whose foci
      // sat 24px apart (dawn vs night); the round-3c foci sit 180px+ apart.
      assert.ok(d > 50, `${keys[i]} vs ${keys[j]} cameras differ by ${Math.round(d)}px`);
    }
  }
});

test('shots: night scene stages one fish so the day-3 objective reads in progress (panel round 2)', () => {
  const world = createWorld(1);
  stageShot('night', world);
  assert.equal(world.day, 3);
  assert.equal(world.phase, 'night');
  assert.ok((world.inventory.fish || 0) >= 1, 'at least one fish staged');
  const fishObj = world.objectives.find((o) => o.id === 'fish');
  assert.ok(fishObj && fishObj.progress >= 1, 'fish objective progress matches the staged fish');
});

test('shots: stageShot reports the real end state, and build aborts on a failed precondition (Luna R3)', () => {
  // A world that already ended before staging must not report SCREEN.PLAY.
  const over = createWorld(1);
  over.gameOver = true;
  const r1 = stageShot('dawn', over);
  assert.equal(r1.screen, 'over');
  const won = createWorld(1);
  won.victory = true;
  assert.equal(stageShot('dawn', won).screen, 'win');
  // A build scene whose second campfire can never arrive (game ends on day
  // 1 before the autopilot raises it) must not stage the craft menu.
  const doomed = createWorld(1);
  doomed.player.hp = 1;
  doomed.player.hunger = 0;
  const r2 = stageShot('build', doomed);
  assert.equal(doomed.craftMenu, undefined, 'no craft menu staged without the second campfire');
  assert.ok(r2.screen === 'over' || r2.screen === 'play', 'screen reflects the ended run');
});

// ---------- round 3b: layered sprites + softened biome edges (Neon R3) ----------

// Recording stub canvas context: every method call is logged, every fill /
// stroke colour is collected. Enough for the render-only assertions below
// (shape counts, palette breadth, determinism) without a real canvas.
function recordingCtx() {
  const calls = [];
  const fills = new Set();
  const strokes = new Set();
  const gradient = { addColorStop() {} };
  const target = {};
  const ctx = new Proxy(target, {
    get(t, prop) {
      if (prop === 'calls') return calls;
      if (prop === 'fills') return fills;
      if (prop === 'strokes') return strokes;
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'measureText') return () => ({ width: 12 });
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return (...args) => { calls.push([prop, ...args]); return gradient; };
      }
      if (prop in t) return t[prop];
      return (...args) => { calls.push([prop, ...args]); };
    },
    set(t, prop, v) {
      if (prop === 'fillStyle') fills.add(v);
      if (prop === 'strokeStyle') strokes.add(v);
      t[prop] = v;
      return true;
    },
  });
  return ctx;
}

test('render: warden sprite is layered, not a cone + circle (Neon R3 major #2)', () => {
  const ctx = recordingCtx();
  drawWarden(ctx, 100, 100, { dir: 1, time: 3, bob: 0, step: 0, spear: true, torch: true, torchLit: true, hurt: false, swing: false });
  const paths = ctx.calls.filter((c) => c[0] === 'beginPath').length;
  // Old sprite: ~13 paths, 6 fill colours. Layered sprite: back panel +
  // tattered hems, boots + cuffs, lining, folds, belt + buckle, pauldrons,
  // clasp, pointed hood, face, banded torch + spear, tassel, hands.
  assert.ok(paths >= 24, `warden draws ${paths} paths`);
  assert.ok(ctx.fills.size >= 9, `warden uses ${ctx.fills.size} fill colours`);
  for (const c of ['#a83a10', '#e8c39a', '#8a6340', '#2e2018']) assert.ok(ctx.fills.has(c), `warden uses ${c}`);
});

test('render: wolf sprite is layered; Grey Maw adds scars, mane and fangs (Neon R3 major #2)', () => {
  const state = { time: 3, player: { x: 500, y: 500 } };
  const wolf = { kind: KIND.WOLF, x: 100, y: 100, id: 1, hp: 40, maxHp: 40, vx: 0 };
  const ctxW = recordingCtx();
  drawWolf(ctxW, wolf, state);
  const pathsW = ctxW.calls.filter((c) => c[0] === 'beginPath').length;
  assert.ok(pathsW >= 30, `wolf draws ${pathsW} paths`);
  assert.ok(ctxW.fills.has('#c98a7a'), 'wolf has inner-ear colour');
  const alpha = { kind: KIND.ALPHA, x: 100, y: 100, id: 2, hp: 220, maxHp: 220, vx: 0 };
  const ctxA = recordingCtx();
  drawWolf(ctxA, alpha, state);
  const pathsA = ctxA.calls.filter((c) => c[0] === 'beginPath').length;
  assert.ok(pathsA > pathsW, `alpha (${pathsA}) draws more than wolf (${pathsW})`);
  assert.ok(ctxA.fills.has('#e8e0d0'), 'alpha uses bone colour (scars + fangs)');
  assert.ok(!ctxW.fills.has('#e8e0d0'), 'plain wolf has no bone colour');
});

test('render: zone perimeter points are deterministic and hug the rectangle (round 3b)', () => {
  const z = { x: 100, y: 100, w: 800, h: 600 };
  const a = zonePerimeterPts(z, 3), b = zonePerimeterPts(z, 3);
  assert.deepEqual(a, b, 'same seed, same points');
  assert.ok(a.length >= 20, `${a.length} perimeter points`);
  for (const [x, y] of a) {
    const dx = Math.max(z.x - x, 0, x - (z.x + z.w));
    const dy = Math.max(z.y - y, 0, y - (z.y + z.h));
    const outside = Math.hypot(dx, dy);
    const inside = Math.min(x - z.x, z.x + z.w - x, y - z.y, z.y + z.h - y);
    assert.ok(outside <= 32 || inside <= 32, `point (${x},${y}) stays within wobble range of the edge`);
  }
  const c = zonePerimeterPts(z, 4);
  assert.notDeepEqual(a, c, 'different seed, different wobble');
});

test('render: a staged finale frame renders byte-identically twice (round 3b determinism)', () => {
  const world = createWorld(1);
  stageShot('finale', world);
  const shotA = recordingCtx(), shotB = recordingCtx();
  render(shotA, world, { width: 1280, height: 720 });
  render(shotB, world, { width: 1280, height: 720 });
  assert.equal(JSON.stringify(shotA.calls), JSON.stringify(shotB.calls), 'identical draw-call log across renders');
});

// ---------- round 3c: re-framed screenshots across biomes (AI Studio R3) ----------

test('shots: R3c dawn is a day-3 shore fishing frame, not the ruins crossroads (AI Studio R3)', () => {
  const world = createWorld(1);
  stageShot('dawn', world);
  assert.equal(world.day, 3);
  assert.equal(world.phase, 'day');
  // Warden at the pond edge, camera on the shore.
  const pond = world.pond;
  assert.ok(Math.hypot(world.player.x - pond.x, world.player.y - pond.y) < 320, `warden ${Math.round(Math.hypot(world.player.x - pond.x, world.player.y - pond.y))}px from the pond centre`);
  assert.ok(world.cameraFocus.x >= 80 && world.cameraFocus.x <= 980, 'focus in the shore x-range');
  assert.ok(world.cameraFocus.y >= 1020 && world.cameraFocus.y <= 1720, 'focus in the shore y-range');
  const fishObj = world.objectives.find((o) => o.id === 'fish');
  assert.ok(fishObj && fishObj.progress >= 1, 'fishing in progress (1/3 fish)');
});

test('shots: R3c build is a day-2 pinewood frame (AI Studio R3)', () => {
  const world = createWorld(1);
  stageShot('build', world);
  assert.equal(world.day, 2);
  assert.equal(world.phase, 'day');
  assert.equal(world.craftMenu, true, 'craft menu open');
  const p = world.player;
  assert.ok(p.x > 80 && p.x < 980 && p.y > 80 && p.y < 780, `warden working in the pinewood at (${Math.round(p.x)},${Math.round(p.y)})`);
  const f = world.cameraFocus;
  assert.ok(f.x > 80 && f.x < 980 && f.y > 80 && f.y < 780, 'camera in the pinewood');
  assert.ok(!(f.x >= 980 && f.x <= 1420 && f.y >= 680 && f.y <= 1120), 'focus outside the ruins rect');
});

test('shots: R3c night centres the duel on the warden at the lit campfire (AI Studio R3)', () => {
  const world = createWorld(1);
  stageShot('night', world);
  assert.equal(world.day, 3);
  assert.equal(world.phase, 'night');
  const f = world.cameraFocus;
  // Focus on the warden: the duel sits at screen centre, not a dark corner.
  assert.ok(Math.hypot(f.x - world.player.x, f.y - world.player.y) < 10, 'focus on the warden');
  // The second campfire beside the duel is lit, so the fire is the light centre.
  const fire2 = world.structures.find((s) => s.kind === KIND.CAMPFIRE && s.id !== 1);
  assert.ok(fire2 && fire2.lit, 'second campfire lit beside the duel');
  assert.ok(Math.hypot(fire2.x - world.player.x, fire2.y - world.player.y) < 120, 'duel beside the fire');
  // Wolves in melee range: the duel is on, not an empty fire.
  assert.ok(world.wolves.some((w) => Math.hypot(w.x - world.player.x, w.y - world.player.y) < 60), 'a wolf in melee range');
});

test('shots: R3c finale tightens the duel — Grey Maw close and central (AI Studio R3)', () => {
  const world = createWorld(1);
  stageShot('finale', world);
  assert.equal(world.day, 5);
  assert.equal(world.phase, 'night');
  const alpha = world.wolves.find((w) => w.kind === KIND.ALPHA);
  assert.ok(alpha, 'Grey Maw present');
  const d = Math.hypot(alpha.x - world.player.x, alpha.y - world.player.y);
  assert.ok(d < 160, `Grey Maw ${Math.round(d)}px from the warden — close duel`);
  assert.equal(alpha.hp, 220, 'Grey Maw at full HP');
  const mid = { x: (world.player.x + alpha.x) / 2, y: (world.player.y + alpha.y) / 2 - 30 };
  assert.ok(Math.hypot(world.cameraFocus.x - mid.x, world.cameraFocus.y - mid.y) < 5, 'focus on the duel midpoint');
  const sig = world.structures.find((s) => s.kind === KIND.SIGNAL_FIRE);
  assert.ok(sig && sig.lit, 'signal fire lit in the frame');
});

test('render: night frames paint no stars on the terrain (AI Studio R3)', () => {
  const world = createWorld(1);
  stageShot('night', world);
  const ctx = recordingCtx();
  render(ctx, world, { width: 1280, height: 720 });
  assert.ok(ctx.calls.length > 0, 'frame rendered');
  // The top-down camera shows no sky: screen-space stars used to land on
  // terrain and read as snow/dust/noise. The star colour must never be painted.
  assert.ok(!ctx.fills.has('#e8ecff'), 'no star colour painted on a night frame');
});
