// EMBERFALL — simulation. step() advances one frame, autopilot() plays the game deterministically.
// Pure game logic: no DOM, no audio, no Math.random — every random roll goes through state.rng.
import {
  WORLD,
  TOTAL_NIGHTS,
  DAY_LENGTH_SEC,
  NIGHT_LENGTH_SEC,
  ZONES,
  CAMP,
  PLAYER,
  ITEMS,
  RECIPES,
  WOLF,
  ALPHA,
  STRUCTURE,
  WEATHER,
  PREY,
  PLOT,
  SNARE,
  FISHING,
  FUEL_PER_WOOD,
  PLACE_RANGE,
} from './config.js';
import { clamp, dist } from './random.js';
import { KIND, objectivesForDay, totalItems, isWarm, nearestOf, nextIdFor, logEvent } from './world.js';

const MAX_DT = 0.05;
const GATHER_RANGE = 78;
const FISH_RANGE = 95;
const ACTION_COOLDOWN = 0.5;
const WHIFF_COOLDOWN = 0.25;
const SPEAR_REACH_BONUS = 14;
const COOK_RANGE = 90;
const COOK_SECONDS = 4;
const RELIGHT_FUEL = 30;
const NEW_FIRE_FUEL = 60;
const PARTICLE_CAP = 400;
const POPUP_LIFE = 1.4;
const BUILD_OFFSET = 44;
const BUILD_CLEARANCE = 50;
const KNOCKBACK = 24;
const SPAWN_MIN_DIST = 500;
const SPAWN_EDGE = 80;
const WOLF_AGGRO_PLAYER = 320;
const WOLF_AGGRO_PALISADE = 260;
const WOLF_HIT_MEMORY = 0.6;
const ONE_TIME_CRAFTS = { torch: 'hasTorch', spear: 'hasSpear' };
const COLORS = { text: '#f2e3c2', good: '#f5b942', bad: '#a31621', wood: '#b07a45', stone: '#8d8d94', spark: '#ff7a2f' };

// ---------- small shared helpers ----------

function isFireKind(s) {
  return s.kind === KIND.CAMPFIRE || s.kind === KIND.SIGNAL_FIRE;
}

function isHeatSource(s) {
  return s.lit && isFireKind(s);
}

function structureRadius(s) {
  return (STRUCTURE[s.kind] && STRUCTURE[s.kind].radius) || 24;
}

function attackRangeFor(player) {
  return PLAYER.attackRange + (player.hasSpear ? SPEAR_REACH_BONUS : 0);
}

function popup(state, x, y, text, color = COLORS.text, agg = null) {
  const duplicate = state.popups.some((p) => p.text === text && p.life > POPUP_LIFE - 0.4);
  if (duplicate) return;
  if (agg) {
    // Gather feedback aggregates: chopping the same tree twice in a row used
    // to spawn two identical "+1 Wood" lines that read as a glitch (panel
    // round 1). One live popup per aggregate key instead — the count climbs
    // ("+2 Wood") and the life refreshes, so the feedback stays readable.
    const live = state.popups.find((p) => p.agg === agg && p.life > 0 && Math.hypot(p.x - x, p.y - y) < 70);
    if (live) {
      live.count = (live.count || 1) + 1;
      live.text = `+${live.count} ${live.label}`;
      live.life = POPUP_LIFE;
      return;
    }
  }
  // Stack: several feedback numbers spawned at one spot in the same frames
  // (e.g. "+1 Stone" + "Crafted Campfire") pile up unreadably. Shift each
  // new popup above the live ones near it, so they read as a list.
  const near = state.popups.filter((p) => p.life > 0 && Math.hypot(p.x - x, p.y - y) < 50).length;
  const m = /^\+1 (.+)$/.exec(text);
  state.popups.push({ x, y: y - near * 20, text, color, life: POPUP_LIFE, maxLife: POPUP_LIFE, agg, count: 1, label: m ? m[1] : text });
}

function burst(state, x, y, count, color, speed = 120) {
  for (let i = 0; i < count; i++) {
    const angle = state.rng.range(0, Math.PI * 2);
    const s = state.rng.range(0.3, 1) * speed;
    const life = state.rng.range(0.35, 0.8);
    state.particles.push({
      x,
      y,
      vx: Math.cos(angle) * s,
      vy: Math.sin(angle) * s - 30,
      life,
      maxLife: life,
      color,
      size: state.rng.range(1.5, 3.5),
    });
  }
}

export function updateObjective(state, id, amount) {
  const objective = state.objectives.find((o) => o.id === id);
  if (!objective) return;
  objective.progress = Math.min(objective.target, objective.progress + amount);
  objective.done = objective.progress >= objective.target;
}

function canAfford(state, cost) {
  return Object.entries(cost).every(([item, n]) => (state.inventory[item] || 0) >= n);
}

function missingCost(state, cost) {
  const missing = [];
  for (const [item, n] of Object.entries(cost)) {
    const have = state.inventory[item] || 0;
    if (have < n) missing.push(`${n - have} ${ITEMS[item].name}`);
  }
  return missing;
}

function hasRoom(state) {
  return totalItems(state) < PLAYER.carryCapacity;
}

// ---------- time & waves ----------

function spawnPoints(state) {
  const { width: W, height: H } = WORLD;
  const r = ZONES.ruins;
  const candidates = [
    { x: SPAWN_EDGE, y: SPAWN_EDGE },
    { x: W - SPAWN_EDGE, y: SPAWN_EDGE },
    { x: W - SPAWN_EDGE, y: H - SPAWN_EDGE },
    { x: SPAWN_EDGE, y: H - SPAWN_EDGE },
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x + r.w, y: r.y + r.h },
    { x: r.x, y: r.y + r.h },
  ];
  const p = state.player;
  const far = candidates.filter((c) => dist(c.x, c.y, p.x, p.y) >= SPAWN_MIN_DIST);
  if (far.length) return far;
  const sorted = [...candidates].sort((a, b) => dist(b.x, b.y, p.x, p.y) - dist(a.x, a.y, p.x, p.y));
  return [sorted[0]];
}

function spawnWolf(state, kind, point) {
  const alpha = kind === KIND.ALPHA;
  const night = state.day;
  const hp = alpha ? ALPHA.hp : WOLF.hpForNight(night);
  const wolf = {
    id: nextIdFor(state.wolves),
    kind,
    x: clamp(point.x + state.rng.range(-60, 60), WOLF.radius, WORLD.width - WOLF.radius),
    y: clamp(point.y + state.rng.range(-60, 60), WOLF.radius, WORLD.height - WOLF.radius),
    hp,
    maxHp: hp,
    state: 'stalk',
    attackCooldown: 0,
    target: null,
    speed: alpha ? ALPHA.speed : WOLF.speedForNight(night),
    radius: alpha ? ALPHA.radius : WOLF.radius,
    facing: 1,
  };
  state.wolves.push(wolf);
  return wolf;
}

export function spawnWave(state) {
  const night = state.day;
  const points = spawnPoints(state);
  const count = WOLF.countForNight(night);
  for (let i = 0; i < count; i++) spawnWolf(state, KIND.WOLF, points[(i + night) % points.length]);
  if (night >= TOTAL_NIGHTS) {
    spawnWolf(state, KIND.ALPHA, points[night % points.length]);
    logEvent(state, `${ALPHA.name} emerges from the ash.`);
  }
  state.wave = night;
}

function beginNight(state) {
  state.phase = 'night';
  spawnWave(state);
  state.waveBanner = state.day >= TOTAL_NIGHTS ? 'Night 5 — Grey Maw hunts' : `Night ${state.day} — the wolves come`;
  state.waveBannerT = 4;
  state.weather.rain = state.day === WEATHER.rainNight ? 0.8 : 0;
  logEvent(state, state.weather.rain > 0 ? `Night ${state.day} falls, with cold rain.` : `Night ${state.day} falls.`);
}

// Returns true when the run ends at this dawn.
function beginDay(state) {
  state.phase = 'day';
  if (state.wolves.length) logEvent(state, 'The wolves melt into the treeline.');
  state.wolves = [];
  state.day += 1;
  state.nightsSurvived += 1;
  state.stats.nights += 1;
  state.score += 100;
  updateObjective(state, 'survive', 1);
  state.weather.rain = 0;
  if (state.day > TOTAL_NIGHTS) {
    const signalLit = state.structures.some((s) => s.kind === KIND.SIGNAL_FIRE && s.lit);
    if (signalLit) {
      state.victory = true;
      state.victoryTime = state.time;
      state.score += 500;
      logEvent(state, 'The signal fire burns — rescue is coming!');
    } else {
      state.gameOver = true;
      state.deathReason = 'The rescue ship passed in the dark.';
      logEvent(state, state.deathReason);
    }
    return true;
  }
  state.objectives = objectivesForDay(state.day);
  for (const bush of state.bushes) bush.berries = 3;
  for (const spot of state.fishSpots) spot.fish = 5;
  logEvent(state, `Day ${state.day} dawns`);
  return false;
}

function advanceTime(state, dt) {
  state.time += dt;
  state.timeInPhase += dt;
  const length = state.phase === 'day' ? DAY_LENGTH_SEC : NIGHT_LENGTH_SEC;
  if (state.timeInPhase < length) return false;
  state.timeInPhase = 0;
  if (state.phase === 'day') {
    beginNight(state);
    return false;
  }
  return beginDay(state);
}

// ---------- vitals & movement ----------

function updateVitals(state, dt) {
  const p = state.player;
  p.hunger = Math.max(0, p.hunger - PLAYER.hungerDrainPerSec * dt);
  if (p.hunger <= 0) p.hp -= PLAYER.hungerDamagePerSec * dt;
  const cold = state.phase === 'night' && !isWarm(state);
  if (cold) p.hp -= PLAYER.coldDamagePerSec * dt;
  p.warm = !cold;
  // Recovery: a fed warden in the warmth slowly heals. Without this, one bad
  // night's damage is permanent and every later night is already lost.
  if (!cold && p.hunger > 60 && p.hp > 0 && p.hp < PLAYER.maxHealth) {
    p.hp = Math.min(PLAYER.maxHealth, p.hp + PLAYER.regenPerSec * dt);
  }
  p.hp = clamp(p.hp, 0, PLAYER.maxHealth);
  if (p.hp > 0) return false;
  const bitten = state.time - (p.lastWolfHitT ?? -99) < WOLF_HIT_MEMORY;
  state.gameOver = true;
  if (bitten) state.deathReason = 'Slain by wolves.';
  else if (p.hunger <= 0) state.deathReason = 'Starved.';
  else if (cold) state.deathReason = 'Froze in the dark.';
  else state.deathReason = 'Slain by wolves.';
  logEvent(state, state.deathReason);
  return true;
}

function solidObstacles(state) {
  const list = [];
  for (const t of state.trees) list.push(t);
  for (const r of state.rocks) list.push(r);
  for (const r of state.ruins) list.push(r);
  for (const s of state.structures) list.push({ x: s.x, y: s.y, radius: structureRadius(s) });
  return list;
}

// Radial push-out: after moving, push the player out of every overlapping
// circle along the line from the obstacle's centre. Unlike per-axis push-out
// (which wedges the player when walking diagonally into a tree — the two axes
// cancel each other), the radial push keeps the tangential slide, so the
// player walks around round obstacles instead of getting stuck on them.
function resolveOverlaps(p, obstacles) {
  for (let pass = 0; pass < 2; pass += 1) {
    for (const o of obstacles) {
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      const d = Math.hypot(dx, dy);
      const reach = o.radius + PLAYER.radius;
      if (d >= reach) continue;
      if (d === 0) {
        p.x = o.x + reach;
        continue;
      }
      const push = reach - d;
      p.x += (dx / d) * push;
      p.y += (dy / d) * push;
    }
  }
  p.x = clamp(p.x, PLAYER.radius, WORLD.width - PLAYER.radius);
  p.y = clamp(p.y, PLAYER.radius, WORLD.height - PLAYER.radius);
}

// The pond is water, not a path: push anything that walks into it back out
// along the ellipse's radial direction (in scaled space, where it is a circle).
// Without this the warden walks on water straight to targets across the pond.
function resolvePond(p, pond, radius) {
  if (!pond) return;
  const rx = pond.rx + radius;
  const ry = pond.ry + radius;
  const u = (p.x - pond.x) / rx;
  const v = (p.y - pond.y) / ry;
  const d2 = u * u + v * v;
  if (d2 >= 1) return;
  if (d2 === 0) {
    p.x = pond.x + rx;
    return;
  }
  const s = 1 / Math.sqrt(d2);
  p.x = pond.x + u * s * rx;
  p.y = pond.y + v * s * ry;
}

function movePlayer(state, input, dt) {
  const p = state.player;
  const mx = clamp(Number(input.moveX) || 0, -1, 1);
  const my = clamp(Number(input.moveY) || 0, -1, 1);
  const obstacles = solidObstacles(state);
  p.x = clamp(p.x + mx * PLAYER.speed * dt, PLAYER.radius, WORLD.width - PLAYER.radius);
  p.y = clamp(p.y + my * PLAYER.speed * dt, PLAYER.radius, WORLD.height - PLAYER.radius);
  resolveOverlaps(p, obstacles);
  resolvePond(p, state.pond, PLAYER.radius);
  p.facing = mx < 0 ? -1 : mx > 0 ? 1 : p.facing;
  p.moving = mx !== 0 || my !== 0;
  p.attackCooldown = Math.max(0, p.attackCooldown - dt);
  p.swingT = Math.max(0, (p.swingT || 0) - dt);
}

// ---------- gathering ----------

function nearestUsable(state) {
  const p = state.player;
  let best = null;
  const consider = (entity, type, range) => {
    const d = dist(p.x, p.y, entity.x, entity.y);
    if (d <= range && (!best || d < best.dist)) best = { entity, type, dist: d };
  };
  for (const t of state.trees) consider(t, 'tree', GATHER_RANGE);
  for (const r of state.rocks) consider(r, 'rock', GATHER_RANGE);
  for (const b of state.bushes) if (b.berries > 0) consider(b, 'bush', GATHER_RANGE);
  for (const f of state.fishSpots) if (f.fish > 0) consider(f, 'fishSpot', FISH_RANGE);
  for (const r of state.ruins) if (r.embers > 0) consider(r, 'ruin', GATHER_RANGE);
  for (const s of state.structures) if (isFireKind(s) && !s.lit) consider(s, 'fire', GATHER_RANGE);
  // Round-5 interactions are human-only: the headless autopilot's verified
  // trajectories (and scores) must never be diverted by a plot, a snare or
  // a feedable fire standing near its path. main.js sets humanDriven.
  if (state.humanDriven) {
    for (const s of state.structures) {
      if (isFireKind(s) && s.lit && s.fuel < 75 && (state.inventory.wood || 0) > 0) consider(s, 'feedFire', GATHER_RANGE);
    }
    for (const plot of state.plots || []) {
      if (plot.stage === 0 && (state.inventory.berry || 0) > 0) consider(plot, 'plotPlant', GATHER_RANGE);
      else if (plot.stage === 3) consider(plot, 'plotHarvest', GATHER_RANGE);
    }
    for (const snare of state.snares || []) if (snare.holds > 0) consider(snare, 'snareCollect', GATHER_RANGE);
  }
  return best;
}

function giveItem(state, kind, x, y, label) {
  state.inventory[kind] = (state.inventory[kind] || 0) + 1;
  state.gathered += 1;
  state.score += 10;
  popup(state, x, y - 20, `+1 ${label}`, COLORS.good, `gather:${kind}`);
}

function gatherTree(state, tree) {
  tree.hp -= 1;
  giveItem(state, 'wood', tree.x, tree.y, 'Wood');
  state.stats.chops += 1;
  burst(state, tree.x, tree.y - 10, 6, COLORS.wood, 140);
  updateObjective(state, 'chop', 1);
  if (tree.hp > 0) return;
  state.trees = state.trees.filter((t) => t !== tree);
  if (!state.stumps) state.stumps = [];
  state.stumps.push({ kind: KIND.STUMP, x: tree.x, y: tree.y, radius: 14 });
  logEvent(state, 'A pine falls.');
}

function gatherRock(state, rock) {
  rock.hp -= 1;
  giveItem(state, 'stone', rock.x, rock.y, 'Stone');
  burst(state, rock.x, rock.y, 5, COLORS.stone, 110);
  updateObjective(state, 'stone', 1);
  if (rock.hp > 0) return;
  state.rocks = state.rocks.filter((r) => r !== rock);
  const flint = state.rng.chance(0.5);
  if (flint && hasRoom(state)) {
    state.inventory.flint += 1;
    popup(state, rock.x, rock.y - 40, '+1 Flint', COLORS.good, 'gather:flint');
  }
}

function relightFire(state, fire) {
  if ((state.inventory.wood || 0) < 1) {
    popup(state, fire.x, fire.y - 30, 'Need 1 Wood', COLORS.bad);
    return false;
  }
  state.inventory.wood -= 1;
  fire.fuel = RELIGHT_FUEL;
  fire.lit = true;
  burst(state, fire.x, fire.y, 10, COLORS.spark, 90);
  popup(state, fire.x, fire.y - 30, 'Fire relit!', COLORS.good);
  logEvent(state, fire.kind === KIND.SIGNAL_FIRE ? 'The signal fire roars again.' : 'The campfire is relit.');
  return true;
}

function catchFish(state, spot) {
  spot.fish -= 1;
  giveItem(state, 'fish', spot.x, spot.y, 'Fish');
  state.stats.fishes += 1;
  updateObjective(state, 'fish', 1);
}

// Human fishing is a timing game (round 5): cast, wait for the bite, strike
// inside the window. The autopilot keeps the legacy instant catch — its
// day-3 fishing objective rides on it, and humanDriven is never set there.
function tryFishHuman(state, spot) {
  const p = state.player;
  const f = state.fishing;
  if ((state.fishingCooldown || 0) > 0) return false;
  if (f && f.spot === spot) {
    if (f.phase === 'bite') {
      state.fishing = null;
      catchFish(state, spot);
      return true;
    }
    // Struck during the wait: the cast is blown.
    state.fishing = null;
    state.fishingCooldown = FISHING.cooldownSec;
    popup(state, p.x, p.y - 30, 'Too early — it bolts!', COLORS.bad);
    return true;
  }
  state.fishing = {
    spot, phase: 'wait', t: 0,
    wait: state.preyRng.range(FISHING.waitMinSec, FISHING.waitMaxSec),
    x: p.x, y: p.y,
  };
  popup(state, p.x, p.y - 30, 'Cast… wait for the bite', COLORS.text);
  return true;
}

function updateFishing(state, dt) {
  state.fishingCooldown = Math.max(0, (state.fishingCooldown || 0) - dt);
  const f = state.fishing;
  if (!f) return;
  const p = state.player;
  if (dist(p.x, p.y, f.x, f.y) > 8 || (f.spot.fish || 0) <= 0) {
    state.fishing = null; // walked away (or the spot ran dry): reel in
    return;
  }
  f.t += dt;
  if (f.phase === 'wait' && f.t >= f.wait) {
    f.phase = 'bite';
    f.t = 0;
    popup(state, f.spot.x, f.spot.y - 26, 'BITE!', COLORS.good);
  } else if (f.phase === 'bite' && f.t > FISHING.windowSec) {
    state.fishing = null;
    state.fishingCooldown = FISHING.cooldownSec;
    popup(state, p.x, p.y - 30, 'It slipped away…', COLORS.bad);
  }
}

// Returns true when the action was spent (so the cooldown applies).
function tryGather(state) {
  const found = nearestUsable(state);
  if (!found) return false;
  const { entity, type } = found;
  if (type === 'fire') return relightFire(state, entity);
  if (type === 'fishSpot' && state.humanDriven) return tryFishHuman(state, entity);
  // Feeding a fire and planting a berry SPEND items — a full pack must not
  // block the two actions that free space up.
  if (type !== 'feedFire' && type !== 'plotPlant' && !hasRoom(state)) {
    popup(state, state.player.x, state.player.y - 30, 'Inventory full', COLORS.bad);
    return false;
  }
  if (type === 'tree') gatherTree(state, entity);
  else if (type === 'rock') gatherRock(state, entity);
  else if (type === 'bush') {
    entity.berries -= 1;
    giveItem(state, 'berry', entity.x, entity.y, 'Berries');
  } else if (type === 'fishSpot') {
    catchFish(state, entity);
  } else if (type === 'ruin') {
    entity.embers -= 1;
    giveItem(state, 'ember', entity.x, entity.y, 'Ember');
    burst(state, entity.x, entity.y, 6, COLORS.spark, 80);
    updateObjective(state, 'ember', 1);
  } else if (type === 'feedFire') {
    state.inventory.wood -= 1;
    entity.fuel = Math.min(STRUCTURE[entity.kind].maxFuel, entity.fuel + FUEL_PER_WOOD);
    burst(state, entity.x, entity.y, 8, COLORS.spark, 90);
    popup(state, entity.x, entity.y - 30, `Fed the fire +${FUEL_PER_WOOD}`, COLORS.good);
  } else if (type === 'plotPlant') {
    state.inventory.berry -= 1;
    entity.stage = 1;
    entity.growth = 0;
    popup(state, entity.x, entity.y - 24, 'Planted berries', COLORS.good);
    logEvent(state, 'Berries planted in the tilled soil.');
  } else if (type === 'plotHarvest') {
    const room = PLAYER.carryCapacity - totalItems(state);
    const n = Math.min(PLOT.yieldBerries, room);
    state.inventory.berry += n;
    state.gathered += n;
    state.score += 10 * n;
    entity.stage = 0;
    entity.growth = 0;
    popup(state, entity.x, entity.y - 24, `+${n} Berries`, COLORS.good, 'gather:berry');
    logEvent(state, 'Harvested the berry plot.');
  } else if (type === 'snareCollect') {
    entity.holds = 0;
    entity.uses = (entity.uses || 0) + 1;
    giveItem(state, 'meat', entity.x, entity.y, 'Meat');
    if (entity.uses >= SNARE.durability) {
      state.snares = state.snares.filter((s) => s !== entity);
      logEvent(state, 'The worn snare snaps apart.');
    } else {
      entity.state = 'arming';
      entity.timer = SNARE.armSec;
      entity.armedFor = 0;
    }
  }
  return true;
}

// ---------- combat ----------

function damageWolf(state, wolf, damage) {
  wolf.hp -= damage;
  wolf.hurtT = 0.2;
  burst(state, wolf.x, wolf.y, 8, COLORS.spark, 160);
  // Damage numbers spawn ABOVE the wolf's HP bar, never on it: the bar sits
  // at wolf.y - 30 (regular) with the GREY MAW nameplate at -54 (alpha), and
  // the old spawn at -24 printed "-22" straight across the bar (panel round 1).
  popup(state, wolf.x, wolf.y - (wolf.kind === KIND.ALPHA ? 68 : 46), `-${damage}`, COLORS.bad);
  if (wolf.hp > 0) return;
  state.wolves = state.wolves.filter((w) => w !== wolf);
  state.kills += 1;
  state.score += 50;
  popup(state, wolf.x, wolf.y - 44, '+50', COLORS.good);
  logEvent(state, 'A wolf falls.');
  if (wolf.kind === KIND.ALPHA) {
    state.score += 200;
    logEvent(state, 'Grey Maw is slain!');
  }
}

function tryAttack(state) {
  const p = state.player;
  p.swingT = 0.2;
  const target = nearestOf(state.wolves, p.x, p.y);
  if (!target || target.dist > attackRangeFor(p)) {
    // Human-only: a swing that finds no wolf can still take a rabbit —
    // hunting. The autopilot's swings stay wolf-only, byte for byte.
    if (state.humanDriven && state.prey && state.prey.length) {
      const prey = nearestOf(state.prey, p.x, p.y);
      if (prey && prey.dist <= attackRangeFor(p)) {
        p.attackCooldown = PLAYER.attackCooldownSec;
        p.facing = prey.entity.x < p.x ? -1 : 1;
        damagePrey(state, prey.entity, p.hasSpear ? PLAYER.attackDamageSpear : PLAYER.attackDamage);
        return;
      }
    }
    p.attackCooldown = WHIFF_COOLDOWN;
    return;
  }
  p.attackCooldown = PLAYER.attackCooldownSec;
  p.facing = target.entity.x < p.x ? -1 : 1;
  damageWolf(state, target.entity, p.hasSpear ? PLAYER.attackDamageSpear : PLAYER.attackDamage);
}

function damagePrey(state, prey, damage) {
  prey.hp -= damage;
  prey.mode = 'flee';
  prey.modeT = PREY.fleeBurstSec;
  const d = dist(prey.x, prey.y, state.player.x, state.player.y) || 1;
  prey.dirX = (prey.x - state.player.x) / d;
  prey.dirY = (prey.y - state.player.y) / d;
  burst(state, prey.x, prey.y, 5, COLORS.bad, 110);
  if (prey.hp > 0) return;
  state.prey = state.prey.filter((r) => r !== prey);
  if (hasRoom(state)) {
    giveItem(state, 'meat', prey.x, prey.y, 'Meat');
  } else {
    popup(state, prey.x, prey.y - 20, 'Pack full — meat lost', COLORS.bad);
  }
  logEvent(state, 'A rabbit is taken.');
}

// ---------- crafting, eating, cooking, fuel ----------

function findBuildSpot(state) {
  const p = state.player;
  const dirs = [[p.facing, 0], [-p.facing, 0], [0, -1], [0, 1]];
  const blockers = [...state.structures, ...state.trees, ...state.rocks];
  for (const [dx, dy] of dirs) {
    const x = clamp(p.x + dx * BUILD_OFFSET, 40, WORLD.width - 40);
    const y = clamp(p.y + dy * BUILD_OFFSET, 40, WORLD.height - 40);
    if (!blockers.some((e) => dist(e.x, e.y, x, y) < BUILD_CLEARANCE)) return { x, y };
  }
  return null;
}

// Human placement (round 5): the player aims with the mouse — main.js
// converts it to world coordinates on the input. A valid aimed spot (near
// the warden, on land, clear of blockers) wins; anything else falls back
// to the legacy auto-spot the autopilot and tests rely on.
function placementSpot(state, input) {
  const p = state.player;
  if (!input || !Number.isFinite(input.placeX) || !Number.isFinite(input.placeY)) return null;
  const x = input.placeX, y = input.placeY;
  if (dist(p.x, p.y, x, y) > PLACE_RANGE) return null;
  if (x < 40 || y < 40 || x > WORLD.width - 40 || y > WORLD.height - 40) return null;
  if (state.pond) {
    const dx = (x - state.pond.x) / (state.pond.rx + 12), dy = (y - state.pond.y) / (state.pond.ry + 12);
    if (dx * dx + dy * dy <= 1) return null;
  }
  const blockers = [...state.structures, ...state.trees, ...state.rocks, ...(state.snares || [])];
  if (blockers.some((e) => dist(e.x, e.y, x, y) < BUILD_CLEARANCE)) return null;
  return { x, y };
}

function tryCraft(state, kind, input) {
  const p = state.player;
  const recipe = RECIPES[kind];
  if (!recipe) {
    popup(state, p.x, p.y - 30, 'Unknown recipe', COLORS.bad);
    return;
  }
  if (ONE_TIME_CRAFTS[kind] && p[ONE_TIME_CRAFTS[kind]]) {
    popup(state, p.x, p.y - 30, 'Already crafted', COLORS.bad);
    return;
  }
  if (kind === 'snare' && (state.snares || []).length >= SNARE.maxActive) {
    popup(state, p.x, p.y - 30, 'Three snares already set', COLORS.bad);
    return;
  }
  const missing = missingCost(state, recipe.cost);
  if (missing.length) {
    popup(state, p.x, p.y - 30, `Need ${missing.join(', ')}`, COLORS.bad);
    return;
  }
  const isStructure = Boolean(STRUCTURE[kind]);
  const isSnare = kind === 'snare';
  const spot = isStructure || isSnare ? placementSpot(state, input) || findBuildSpot(state) : null;
  if ((isStructure || isSnare) && !spot) {
    popup(state, p.x, p.y - 30, 'No room to build here', COLORS.bad);
    return;
  }
  for (const [item, n] of Object.entries(recipe.cost)) state.inventory[item] = Math.max(0, state.inventory[item] - n);
  state.crafted += 1;
  state.stats.crafts += 1;
  state.score += 25;
  if (isSnare) {
    state.snares = state.snares || [];
    state.snares.push({
      id: nextIdFor(state.snares), kind: 'snare', x: spot.x, y: spot.y, radius: 14,
      state: 'arming', timer: SNARE.armSec, armedFor: 0, holds: 0, uses: 0,
    });
    burst(state, spot.x, spot.y, 8, COLORS.wood, 90);
    logEvent(state, 'A snare trap is set.');
  } else if (isStructure) {
    state.structures.push({
      id: nextIdFor(state.structures),
      kind,
      x: spot.x,
      y: spot.y,
      hp: STRUCTURE[kind].hp,
      fuel: kind === KIND.PALISADE ? 0 : NEW_FIRE_FUEL,
      lit: kind !== KIND.PALISADE,
    });
    burst(state, spot.x, spot.y, 10, kind === KIND.PALISADE ? COLORS.wood : COLORS.spark, 100);
  } else if (kind === 'torch') {
    p.hasTorch = true;
    p.torchLit = true;
  } else if (kind === 'spear') {
    p.hasSpear = true;
  }
  popup(state, p.x, p.y - 30, `Crafted ${recipe.name}`, COLORS.good);
  logEvent(state, `Crafted ${recipe.name}.`);
  updateObjective(state, kind, 1);
}

function tryEat(state, kind) {
  const p = state.player;
  const item = ITEMS[kind];
  if (!item || !item.food) {
    popup(state, p.x, p.y - 30, "Can't eat that", COLORS.bad);
    return;
  }
  if ((state.inventory[kind] || 0) <= 0) {
    popup(state, p.x, p.y - 30, `No ${item.name}`, COLORS.bad);
    return;
  }
  if (p.hunger >= PLAYER.maxHunger) {
    popup(state, p.x, p.y - 30, 'Already full', COLORS.text);
    return;
  }
  state.inventory[kind] -= 1;
  const before = p.hunger;
  p.hunger = Math.min(PLAYER.maxHunger, p.hunger + item.food);
  popup(state, p.x, p.y - 30, `+${Math.round(p.hunger - before)} Hunger`, COLORS.good);
}

function cookNearFire(state, dt) {
  const p = state.player;
  if (state.cookTimer === undefined) state.cookTimer = 0;
  const nearFire = state.structures.some((s) => isHeatSource(s) && dist(s.x, s.y, p.x, p.y) <= COOK_RANGE);
  // One cooking flow for everything raw (round 5: meat joins fish). Fish
  // cooks first — the day-3 objective counts it. The autopilot never holds
  // meat, so its cooking behaviour is unchanged.
  const raw = (state.inventory.fish || 0) > 0 ? 'fish' : (state.inventory.meat || 0) > 0 ? 'meat' : null;
  if (!nearFire || !raw) {
    state.cookTimer = 0;
    return;
  }
  state.cookTimer += dt;
  if (state.cookTimer < COOK_SECONDS) return;
  state.cookTimer = 0;
  if (raw === 'fish') {
    state.inventory.fish -= 1;
    state.inventory.cookedFish += 1;
    popup(state, p.x, p.y - 30, '+1 Cooked Fish', COLORS.good);
    updateObjective(state, 'cook', 1);
  } else {
    state.inventory.meat -= 1;
    state.inventory.cookedMeat += 1;
    popup(state, p.x, p.y - 30, '+1 Cooked Meat', COLORS.good);
  }
  state.stats.cooks += 1;
}

function burnFuel(state, dt) {
  for (const s of state.structures) {
    if (!isHeatSource(s)) continue;
    s.fuel -= STRUCTURE[s.kind].fuelBurnPerSec * dt;
    if (state.weather.rain > 0) s.fuel -= WEATHER.rainFuelDrainPerSec * dt;
    if (s.fuel > 0) continue;
    s.fuel = 0;
    s.lit = false;
    const signal = s.kind === KIND.SIGNAL_FIRE;
    popup(state, s.x, s.y - 30, signal ? 'The signal fire died!' : 'Your campfire went out!', COLORS.bad);
    logEvent(state, signal ? 'The signal fire died.' : 'A campfire went out.');
  }
}

// ---------- wolves ----------

function nearestTarget(state, wolf) {
  const p = state.player;
  // Grey Maw hunts the warden, always — the alpha is the final fight, not a
  // piece of furniture-chewing AI. Without this he spends night 5 chewing
  // the palisade while the warden waits at the signal fire, and the pack
  // finishes the warden after the defences fall (seed 3).
  if (wolf.kind === KIND.ALPHA) return { type: 'player', entity: p };
  // Fire hesitation: a warden standing in the warm light of a lit fire is NOT
  // the wolves' first target — they chew the defences (palisade, then the fire
  // itself) instead. Standing in the dark, the warden is prey. This is the
  // core night loop: firelight is safety, and the pack tests it.
  const playerWarm = isWarm(state);
  if (!playerWarm && dist(wolf.x, wolf.y, p.x, p.y) < WOLF_AGGRO_PLAYER) {
    return { type: 'player', entity: p };
  }
  const palisade = nearestOf(state.structures.filter((s) => s.kind === KIND.PALISADE), wolf.x, wolf.y);
  if (palisade && palisade.dist <= WOLF_AGGRO_PALISADE) return { type: 'structure', entity: palisade.entity };
  // A lit signal fire repels ordinary wolves: they circle its light instead of
  // chewing it or the warden sheltering by it. Only Grey Maw is fearless
  // enough to come in — the alpha is the final fight, not the pack.
  const signal = state.structures.find((s) => s.kind === KIND.SIGNAL_FIRE && s.lit);
  if (signal && wolf.kind !== KIND.ALPHA) {
    const dFire = dist(wolf.x, wolf.y, signal.x, signal.y);
    const holdR = STRUCTURE.signalFire.warmRadius + 60;
    if (dFire < holdR + 120) {
      const d = Math.max(1, dFire);
      return {
        type: 'hold',
        entity: { x: signal.x + ((wolf.x - signal.x) / d) * holdR, y: signal.y + ((wolf.y - signal.y) / d) * holdR },
      };
    }
  }
  const fire = nearestOf(state.structures.filter((s) => isHeatSource(s) && (wolf.kind === KIND.ALPHA || s.kind !== KIND.SIGNAL_FIRE)), wolf.x, wolf.y);
  if (fire) return { type: 'structure', entity: fire.entity };
  return { type: 'player', entity: p };
}

function inWarmLight(state, wolf) {
  return state.structures.some((s) => isHeatSource(s) && dist(s.x, s.y, wolf.x, wolf.y) <= STRUCTURE[s.kind].warmRadius);
}

function wolfBitePlayer(state, wolf, damage) {
  const p = state.player;
  p.hp = Math.max(0, p.hp - damage);
  p.lastWolfHitT = state.time;
  // Damage taken spawns BELOW the warden: the old spot (p.y - 30) rose straight
  // into Grey Maw's nameplate while duelling the alpha (cover, round 2).
  popup(state, p.x, p.y + 34, `-${damage}`, COLORS.bad);
  burst(state, p.x, p.y, 6, COLORS.bad, 120);
  const d = dist(wolf.x, wolf.y, p.x, p.y) || 1;
  p.x = clamp(p.x + ((p.x - wolf.x) / d) * KNOCKBACK, PLAYER.radius, WORLD.width - PLAYER.radius);
  p.y = clamp(p.y + ((p.y - wolf.y) / d) * KNOCKBACK, PLAYER.radius, WORLD.height - PLAYER.radius);
}

function wolfChewStructure(state, structure, damage) {
  // Teeth vs timber/stone is slow work: structures take half damage, so a
  // warden who fights back can save the fire; a warden who watches loses it.
  const dealt = Math.max(1, Math.round(damage * 0.5));
  structure.hp = Math.max(0, structure.hp - dealt);
  burst(state, structure.x, structure.y, 4, COLORS.wood, 90);
  if (structure.hp > 0) return;
  state.structures = state.structures.filter((s) => s !== structure);
  logEvent(state, structure.kind === KIND.PALISADE ? 'A palisade falls!' : 'The campfire is smashed!');
}

function updateWolves(state, dt) {
  for (const wolf of state.wolves) {
    const cfg = wolf.kind === KIND.ALPHA ? ALPHA : WOLF;
    const target = nearestTarget(state, wolf);
    const { x: tx, y: ty } = target.entity;
    wolf.target = target.type === 'player' ? 'player' : target.entity.id;
    wolf.attackCooldown = Math.max(0, wolf.attackCooldown - dt);
    wolf.hurtT = Math.max(0, (wolf.hurtT || 0) - dt);
    const reach = cfg.attackRange + (target.type === 'structure' ? structureRadius(target.entity) : 0);
    const d = dist(wolf.x, wolf.y, tx, ty);
    const stopAt = reach * 0.85;
    if (d > stopAt) {
      const speed = wolf.speed * (inWarmLight(state, wolf) ? 0.5 : 1);
      const stepLen = Math.min(speed * dt, d - stopAt);
      wolf.facing = tx < wolf.x ? -1 : 1;
      wolf.x = clamp(wolf.x + ((tx - wolf.x) / d) * stepLen, wolf.radius, WORLD.width - wolf.radius);
      wolf.y = clamp(wolf.y + ((ty - wolf.y) / d) * stepLen, wolf.radius, WORLD.height - wolf.radius);
      resolvePond(wolf, state.pond, wolf.radius);
    }
    const inReach = dist(wolf.x, wolf.y, tx, ty) <= reach;
    wolf.state = inReach ? 'attack' : target.type === 'player' ? 'charge' : 'stalk';
    // 'hold' means circling the signal fire's light: the wolf never attacks.
    if (target.type === 'hold') continue;
    if (!inReach || wolf.attackCooldown > 0) continue;
    // Hesitation in the firelight: a wolf inside warm light attacks slower.
    wolf.attackCooldown = cfg.attackCooldownSec * (inWarmLight(state, wolf) ? 1.8 : 1);
    if (target.type === 'player') wolfBitePlayer(state, wolf, cfg.damage);
    else wolfChewStructure(state, target.entity, cfg.damage);
  }
}

// ---------- round 5: prey, snares, plots ----------
// All randomness here flows through state.preyRng — never state.rng — so
// the legacy seeded stream (wolves, gather rolls, verified scores) is
// untouched. Prey are invisible to wolf AI and to the autopilot: they are
// never obstacles, never targets, never objectives.

function updatePrey(state, dt) {
  if (!state.prey) return;
  const p = state.player;
  const rng = state.preyRng;
  for (const r of state.prey) {
    r.modeT -= dt;
    const dPlayer = dist(r.x, r.y, p.x, p.y);
    if (dPlayer < PREY.spookRadius && r.mode !== 'flee' && r.mode !== 'trot') {
      r.mode = 'flee';
      r.modeT = PREY.fleeBurstSec;
      const d = dPlayer || 1;
      const jitter = rng.range(-0.4, 0.4);
      const ca = Math.cos(jitter), sa = Math.sin(jitter);
      const ax = (r.x - p.x) / d, ay = (r.y - p.y) / d;
      r.dirX = ax * ca - ay * sa;
      r.dirY = ax * sa + ay * ca;
    }
    if (r.modeT <= 0) {
      if (r.mode === 'flee') { r.mode = 'trot'; r.modeT = PREY.trotSec; }
      else if (r.mode === 'trot') { r.mode = 'pause'; r.modeT = PREY.idlePauseSec * rng.range(0.6, 1.4); }
      else if (r.mode === 'pause') {
        r.mode = 'hop';
        r.modeT = PREY.idleHopSec * rng.range(0.7, 1.3);
        // Wander, but drift home when far out so the thicket keeps its game.
        const dHome = dist(r.x, r.y, r.homeX, r.homeY);
        let a = rng.range(0, Math.PI * 2);
        if (dHome > 240) a = Math.atan2(r.homeY - r.y, r.homeX - r.x) + rng.range(-0.6, 0.6);
        r.dirX = Math.cos(a);
        r.dirY = Math.sin(a);
      } else { r.mode = 'pause'; r.modeT = PREY.idlePauseSec * rng.range(0.6, 1.4); }
    }
    let speed = 0;
    if (r.mode === 'flee') speed = PREY.fleeBurstSpeed;
    else if (r.mode === 'trot') speed = PREY.trotSpeed;
    else if (r.mode === 'hop') {
      speed = PREY.idleSpeed;
      // An armed snare smells of bait: idle hops bend toward it.
      const snare = (state.snares || []).find((s) => s.state === 'armed' && dist(s.x, s.y, r.x, r.y) < SNARE.lureRadius);
      if (snare) {
        const d = dist(snare.x, snare.y, r.x, r.y) || 1;
        r.dirX = r.dirX * 0.5 + ((snare.x - r.x) / d) * 0.5;
        r.dirY = r.dirY * 0.5 + ((snare.y - r.y) / d) * 0.5;
        const n = Math.hypot(r.dirX, r.dirY) || 1;
        r.dirX /= n; r.dirY /= n;
      }
    }
    if (speed > 0) {
      r.x = clamp(r.x + r.dirX * speed * dt, 30, WORLD.width - 30);
      r.y = clamp(r.y + r.dirY * speed * dt, 30, WORLD.height - 30);
      resolvePond(r, state.pond, PREY.radius);
      r.facing = r.dirX < 0 ? -1 : r.dirX > 0 ? 1 : r.facing || 1;
    }
  }
  // Slow respawn keeps the island stocked without ever crowding it.
  state.preyRespawnT = (state.preyRespawnT || 0) + dt;
  if (state.prey.length < PREY.count && state.preyRespawnT >= PREY.respawnSec) {
    state.preyRespawnT = 0;
    const born = spawnPreyAt(state);
    if (born) state.prey.push(born);
  }
}

function spawnPreyAt(state) {
  const rng = state.preyRng;
  const p = state.player;
  for (let tries = 0; tries < 40; tries++) {
    const a = rng.range(0, Math.PI * 2);
    const r = rng.range(PREY.spawnMinCampDist, PREY.spawnMaxCampDist);
    const x = clamp(CAMP.x + Math.cos(a) * r, 60, WORLD.width - 60);
    const y = clamp(CAMP.y + Math.sin(a) * r, 60, WORLD.height - 60);
    if (dist(x, y, p.x, p.y) < PREY.respawnMinPlayerDist) continue;
    const pond = state.pond;
    const dx = (x - pond.x) / (pond.rx + 46), dy = (y - pond.y) / (pond.ry + 46);
    if (dx * dx + dy * dy <= 1) continue;
    const id = state.prey.reduce((m, q) => Math.max(m, q.id || 0), 0) + 1;
    return {
      id, kind: KIND.RABBIT, x, y, homeX: x, homeY: y, hp: PREY.hp,
      mode: 'pause', modeT: rng.range(0, PREY.idlePauseSec), dirX: 0, dirY: 0, hopSeed: rng.range(0, 100),
    };
  }
  return null;
}

function updateSnares(state, dt) {
  if (!state.snares) return;
  const p = state.player;
  for (const s of state.snares) {
    if (s.state === 'arming') {
      s.timer -= dt;
      if (s.timer <= 0) { s.state = 'armed'; s.armedFor = 0; }
      continue;
    }
    if (s.state !== 'armed') continue;
    s.armedFor += dt;
    let caught = null;
    for (const r of state.prey || []) {
      if (dist(r.x, r.y, s.x, s.y) <= SNARE.snapRadius) { caught = r; break; }
    }
    if (!caught && s.armedFor >= SNARE.pitySec && dist(p.x, p.y, s.x, s.y) > 120) {
      const near = nearestOf(state.prey || [], s.x, s.y);
      if (near && near.dist <= SNARE.pityRange) caught = near.entity;
    }
    if (caught) {
      state.prey = state.prey.filter((r) => r !== caught);
      s.state = 'sprung';
      s.holds = 1;
      popup(state, s.x, s.y - 22, 'The snare snaps shut!', COLORS.good);
      logEvent(state, 'A snare caught a rabbit.');
    }
  }
}

function updatePlots(state, dt) {
  if (!state.plots) return;
  const rate = state.phase === 'night' ? PLOT.nightGrowthRate : 1;
  for (const plot of state.plots) {
    if (plot.stage !== 1 && plot.stage !== 2) continue;
    plot.growth += dt * rate;
    plot.stage = plot.growth >= PLOT.growthSec ? 3 : plot.growth >= PLOT.growthSec * 0.4 ? 2 : 1;
  }
}

// ---------- effects ----------

function updateEffects(state, dt) {
  for (const p of state.particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.92;
    p.vy = p.vy * 0.92 + 40 * dt;
    p.life -= dt;
  }
  state.particles = state.particles.filter((p) => p.life > 0);
  if (state.particles.length > PARTICLE_CAP) state.particles.splice(0, state.particles.length - PARTICLE_CAP);
  for (const p of state.popups) {
    p.y -= 26 * dt;
    p.life -= dt;
  }
  state.popups = state.popups.filter((p) => p.life > 0);
  if (Array.isArray(state.floaters)) {
    for (const f of state.floaters) f.life = (f.life || 0) - dt;
    state.floaters = state.floaters.filter((f) => f.life > 0);
  }
  state.waveBannerT = Math.max(0, (state.waveBannerT || 0) - dt);
}

// ---------- step ----------

export function step(state, input, dt) {
  const frame = clamp(Number(dt) || 0, 0, MAX_DT);
  const inp = input || neutralInput();
  if (state.gameOver || state.victory) {
    updateEffects(state, frame);
    return state;
  }
  if (advanceTime(state, frame) || updateVitals(state, frame)) {
    updateEffects(state, frame);
    return state;
  }
  movePlayer(state, inp, frame);
  state.actionCooldown = Math.max(0, (state.actionCooldown || 0) - frame);
  if (inp.action && state.actionCooldown <= 0 && tryGather(state)) state.actionCooldown = ACTION_COOLDOWN;
  if (inp.attack && state.player.attackCooldown <= 0) tryAttack(state);
  if (inp.craft) tryCraft(state, inp.craft, inp);
  if (inp.eat) tryEat(state, inp.eat);
  cookNearFire(state, frame);
  burnFuel(state, frame);
  updateWolves(state, frame);
  updatePrey(state, frame);
  updateSnares(state, frame);
  updatePlots(state, frame);
  updateFishing(state, frame);
  updateEffects(state, frame);
  return state;
}

// ---------- autopilot ----------

function neutralInput() {
  return { moveX: 0, moveY: 0, action: false, attack: false, craft: null, eat: null, mouseX: 0, mouseY: 0, mouseDown: false };
}

function steerTo(state, tx, ty) {
  const p = state.player;
  const dx = tx - p.x;
  const dy = ty - p.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d <= 8) return { moveX: 0, moveY: 0 };
  return { moveX: dx / d, moveY: dy / d };
}

function approach(state, input, entity, stopDist, creep = true) {
  const p = state.player;
  const d = dist(p.x, p.y, entity.x, entity.y);
  const move = steerTo(state, entity.x, entity.y);
  if (d > stopDist) return Object.assign(input, move);
  input.action = true;
  if (creep) {
    input.moveX = move.moveX * 0.25;
    input.moveY = move.moveY * 0.25;
  }
  return input;
}

function bestEdible(inv) {
  return ['cookedFish', 'berry', 'fish'].find((kind) => (inv[kind] || 0) > 0) || null;
}

function nightPlan(state, input, wolf, range) {
  const p = state.player;
  // Fight only the wolves that come into your firelight. A wolf out in the
  // dark is bait: chasing it leaves the warmth and the pack bites you there.
  if (wolf && wolf.dist <= 120 && inWarmLight(state, wolf.entity)) {
    Object.assign(input, steerTo(state, wolf.entity.x, wolf.entity.y));
    input.attack = wolf.dist <= range;
    return input;
  }
  // Anchor at the lit signal fire when one exists: it repels the ordinary
  // pack, so the final night is fought there against Grey Maw alone — not at
  // the campfire, where the whole pack can reach you.
  const signal = state.structures.find((s) => s.kind === KIND.SIGNAL_FIRE && s.lit);
  const fire = signal
    ? { entity: signal, dist: dist(p.x, p.y, signal.x, signal.y) }
    : nearestOf(state.structures.filter(isHeatSource), p.x, p.y);
  if (fire) {
    if (fire.dist > 60) Object.assign(input, steerTo(state, fire.entity.x, fire.entity.y));
    return input;
  }
  const unlit = nearestOf(state.structures.filter(isFireKind), p.x, p.y);
  if (unlit && (state.inventory.wood || 0) >= 1) return approach(state, input, unlit.entity, 60, true);
  if (!unlit && canAfford(state, RECIPES.campfire.cost) && findBuildSpot(state)) {
    input.craft = 'campfire';
    return input;
  }
  const tree = nearestOf(state.trees, p.x, p.y);
  return tree ? approach(state, input, tree.entity, 60) : input;
}

function chooseDayCraft(state) {
  const p = state.player;
  const day = state.day;
  const has = (kind) => state.structures.some((s) => s.kind === kind);
  const extraCampfire = state.structures.some((s) => s.kind === KIND.CAMPFIRE && s.id !== 1);
  const wanted = [
    day === 1 && !extraCampfire && 'campfire',
    day === 2 && !has(KIND.PALISADE) && 'palisade',
    day === 4 && !p.hasSpear && 'spear',
    day === 5 && !has(KIND.SIGNAL_FIRE) && 'signalFire',
  ].find(Boolean);
  if (!wanted || !canAfford(state, RECIPES[wanted].cost)) return null;
  if (STRUCTURE[wanted] && !findBuildSpot(state)) return null;
  return wanted;
}

function dayPlan(state, input) {
  const p = state.player;
  const inv = state.inventory;
  const craft = chooseDayCraft(state);
  if (craft) {
    input.craft = craft;
    return input;
  }
  // Light the signal fire the moment it is built. An unlit signal fire is
  // just a pile of wood, and night 5 is fought in its light — if it is still
  // dark at dusk, the pack can reach the warden at the campfire instead.
  const signalUnlit = state.structures.find((s) => s.kind === KIND.SIGNAL_FIRE && !s.lit);
  if (signalUnlit && (inv.wood || 0) >= 1) return approach(state, input, signalUnlit, 60, true);
  if (!hasRoom(state)) {
    const fire = nearestOf(state.structures.filter(isHeatSource), p.x, p.y);
    if (fire && fire.dist > 60) Object.assign(input, steerTo(state, fire.entity.x, fire.entity.y));
    return input;
  }
  if (state.day === 3 && (inv.fish || 0) < 3) {
    const spot = nearestOf(state.fishSpots.filter((f) => f.fish > 0), p.x, p.y);
    if (spot) return approach(state, input, spot.entity, 80, false);
  }
  const signalBuilt = state.structures.some((s) => s.kind === KIND.SIGNAL_FIRE);
  if (state.day >= 4 && (inv.ember || 0) < 3 && !signalBuilt) {
    const ruin = nearestOf(state.ruins.filter((r) => r.embers > 0), p.x, p.y);
    if (ruin) return approach(state, input, ruin.entity, 60);
  }
  const needFlint = state.day >= 3 && !p.hasSpear && (inv.flint || 0) < 2;
  const tree = nearestOf(state.trees, p.x, p.y);
  const rock = nearestOf(state.rocks, p.x, p.y);
  const bush = nearestOf(state.bushes.filter((b) => b.berries > 0), p.x, p.y);
  // Food first: a belly that empties on day 2 kills more wardens than any wolf.
  // Berries before the deep wood grind, then stone, then top-ups.
  let goal = null;
  if ((inv.berry || 0) < 4 && bush) goal = bush;
  else if ((inv.wood || 0) < 8 && tree) goal = tree;
  else if (((inv.stone || 0) < 4 || needFlint) && rock) goal = rock;
  else if ((inv.berry || 0) < 6 && bush) goal = bush;
  else if ((inv.wood || 0) < 14 && tree) goal = tree;
  else if ((inv.stone || 0) < 6 && rock) goal = rock;
  else goal = tree || rock || bush;
  return goal ? approach(state, input, goal.entity, 60) : input;
}

export function autopilot(state) {
  const input = neutralInput();
  if (!state || state.gameOver || state.victory) return input;
  const p = state.player;
  const range = attackRangeFor(p);
  const wolf = nearestOf(state.wolves, p.x, p.y);
  if (wolf && wolf.dist <= range + 24) {
    if (wolf.dist > range * 0.8) Object.assign(input, steerTo(state, wolf.entity.x, wolf.entity.y));
    input.attack = wolf.dist <= range;
    return input;
  }
  if (p.hunger < 65) {
    const food = bestEdible(state.inventory);
    if (food) {
      input.eat = food;
      return input;
    }
  }
  return state.phase === 'night' ? nightPlan(state, input, wolf, range) : dayPlan(state, input);
}
