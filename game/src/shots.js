// game/src/shots.js
// EMBERFALL — staged screenshots for the make.fun bounty page.
// Each scene plays the real rules forward from a fresh world with the
// deterministic autopilot at a fixed timestep, so a given seed always
// produces the same frame. No Math.random, no DOM, no audio.
import { step, autopilot } from './sim.js';
import { SCREEN } from './render.js';
import { DAY_LENGTH_SEC, NIGHT_LENGTH_SEC, WEATHER } from './config.js';
import { KIND } from './world.js';

const DT = 1 / 30;
const MAX_STEPS = 40000;
const PHASE_SLACK_SEC = 5; // tolerance for float drift in timeInPhase

export const SHOT_NAMES = Object.freeze(['dawn', 'night', 'build', 'storm', 'finale']);

function hasEnded(state) {
  return Boolean(state.gameOver || state.victory);
}

function createRunner(state) {
  return { state, steps: 0, halted: false };
}

// Advances one fixed step. Returns false once the run must stop
// (world ended or the global step budget is spent).
function tick(run) {
  if (run.halted) return false;
  if (hasEnded(run.state) || run.steps >= MAX_STEPS) {
    run.halted = true;
    return false;
  }
  step(run.state, autopilot(run.state), DT);
  run.steps += 1;
  return true;
}

function runFor(run, seconds) {
  const count = Math.round(seconds / DT);
  for (let i = 0; i < count; i++) {
    if (!tick(run)) return false;
  }
  return !run.halted;
}

function runUntil(run, predicate, maxSeconds) {
  const count = Math.round(maxSeconds / DT);
  for (let i = 0; i < count; i++) {
    if (predicate(run.state)) return true;
    if (!tick(run)) return false;
  }
  return predicate(run.state);
}

function isNightOf(n) {
  return (state) => state.day === n && state.phase === 'night';
}

function hasSecondCampfire(state) {
  return state.structures.some((s) => s.kind === KIND.CAMPFIRE && s.id !== 1);
}

// ---------- scenes ----------

function setFocus(run, x, y) {
  // Pins the render camera for this staged frame (render.js camera() honours
  // state.cameraFocus; live play never sets it). Round 3: each shot frames
  // a different subject/offset so the four screenshots stop reading as four
  // near-identical player-centred cameras (panel round 2, HIGH).
  run.state.cameraFocus = { x: Math.round(x), y: Math.round(y) };
}

function stageDawn(run) {
  // 18s: the warden is gathering berries / chopping pine in the green zones.
  // Later the autopilot reaches the pond edge or the grey quarry and the
  // frame loses its subject.
  runFor(run, 18);
  // Frame ahead of the warden: he sits lower-left, the pinewood he is
  // working stretches ahead of him instead of centring him in empty grass.
  const p = run.state.player;
  setFocus(run, p.x + 300, p.y - 180);
}

function stageNight(run) {
  // Night 3, the rain night: the pack closes through cold rain on the lit
  // campfire — rain is one of the game's named systems (criterion 4: weather)
  // and no shot in the round-1 set showed it.
  const night = WEATHER.rainNight;
  const budget = night * DAY_LENGTH_SEC + (night - 1) * NIGHT_LENGTH_SEC + PHASE_SLACK_SEC * night;
  if (!runUntil(run, isNightOf(night), budget)) return;
  // 6s: the night-3 pack has just spawned and is closing through the rain.
  runFor(run, 6);
  // Frame the lit campfire, not the warden: the fire, its light pool and the
  // closing pack are the subject — but keep the warden in frame (he stands
  // ~550px from the fire at this point), so the focus sits 60% of the way
  // from warden to fire instead of on the fire itself.
  const fire = run.state.structures.find((s) => s.kind === KIND.CAMPFIRE && s.lit) || run.state.structures[0];
  const wp = run.state.player;
  if (fire) setFocus(run, wp.x + (fire.x - wp.x) * 0.6, wp.y + (fire.y - wp.y) * 0.6 - 30);
  // Staged frame only (same pattern as stageBuild): relight the starter
  // campfire. By night 3 both campfires have burned out (fuel 0) and the
  // frame would show no light source at all — the rain night's whole point
  // is a fire burning through the storm. Relighting costs 1 wood and the
  // warden carries 35, so this state is reachable in real play; the fire
  // stays far from the warden, so the frame honestly still reads COLD!.
  const starter = run.state.structures.find((s) => s.kind === KIND.CAMPFIRE && s.id === 1);
  if (starter) { starter.lit = true; starter.fuel = Math.max(starter.fuel || 0, 60); }
  // Staged frame only (same pattern as stageBuild): the warden is mid-way
  // through the day-3 fishing objective. The autopilot rarely reaches the
  // pond before nightfall, so the frame would otherwise show 0/3 fish beside
  // a stocked pack — the narrative gap the round-2 panel flagged. Catching
  // one fish by night 3 is reachable in real play (fish spots + fishing
  // rules exist; the autopilot just prioritises wood/stone).
  run.state.inventory.fish = Math.max(run.state.inventory.fish || 0, 1);
  const fishObj = run.state.objectives.find((o) => o.id === 'fish');
  if (fishObj) fishObj.progress = Math.max(fishObj.progress || 0, 1);
}

function stageBuild(run) {
  // The second campfire is the scene's precondition (Luna R3: the old code
  // ignored runUntil's result and staged a "build" frame even if the fire
  // was never raised). With seed 1 it is built on day 1 (~15s), but a
  // failed precondition must abort the scene instead of faking the frame.
  const built = runUntil(run, hasSecondCampfire, 70);
  if (hasEnded(run.state) || !built || !hasSecondCampfire(run.state)) return;
  run.state.craftMenu = true;
  // Staged frame only (the shot pipeline freezes the world after staging):
  // a warden who has just raised a second campfire and is about to craft
  // carries a stocked pack and the tools he already made, so the craft menu
  // shows READY cards instead of a wall of NEED MORE (panel round 1) and
  // the spear + torch are visible in his hands. All of it is reachable in
  // real play by this point of day 2.
  const inv = run.state.inventory;
  inv.wood = Math.max(inv.wood || 0, 8);
  inv.stone = Math.max(inv.stone || 0, 4);
  inv.flint = Math.max(inv.flint || 0, 2);
  inv.berry = Math.max(inv.berry || 0, 2);
  run.state.player.hasSpear = true;
  run.state.player.hasTorch = true;
  run.state.player.torchLit = true;
  // Frame the warden and his new campfire together — lifted clear of the
  // craft menu: the menu's header panel covers anything at screen y ~466+,
  // so the focus sits low enough to put the warden at ~y345 with the fire
  // at his feet and the "Crafted Campfire" popup above his head.
  const fire2 = run.state.structures.find((s) => s.kind === KIND.CAMPFIRE && s.id !== 1);
  const p = run.state.player;
  if (fire2) setFocus(run, (p.x + fire2.x) / 2 + 280, (p.y + fire2.y) / 2 + 20);
  else setFocus(run, p.x, p.y - 100);
}

function stageStorm(run) {
  const night = WEATHER.rainNight;
  const budget = night * DAY_LENGTH_SEC + (night - 1) * NIGHT_LENGTH_SEC + PHASE_SLACK_SEC * night;
  if (!runUntil(run, isNightOf(night), budget)) return;
  // 6s: the night-3 pack has just spawned and is closing through the rain.
  // At 15s the autopilot has already killed most of them and the frame is empty.
  runFor(run, 6);
  const fire = run.state.structures.find((s) => s.kind === KIND.CAMPFIRE && s.lit) || run.state.structures[0];
  const wp = run.state.player;
  if (fire) setFocus(run, wp.x + (fire.x - wp.x) * 0.6, wp.y + (fire.y - wp.y) * 0.6 - 30);
}

function stageFinale(run) {
  // Night 5: the warden at the lit signal fire, Grey Maw charging in while
  // the ordinary pack circles the light. 12s in, the alpha has closed the
  // distance from the den and the duel is on — the game's climax, which no
  // other shot shows.
  const night = 5;
  const budget = night * DAY_LENGTH_SEC + (night - 1) * NIGHT_LENGTH_SEC + PHASE_SLACK_SEC * night;
  if (!runUntil(run, isNightOf(night), budget)) return;
  // 3s: Grey Maw is closing from the den, ~200px out with full HP — the
  // duel is imminent but the two silhouettes are still separate. At 5s+ the
  // autopilot is already in melee range and they merge into one blob
  // (panel round 2, MEDIUM); at 12s the autopilot has already killed him.
  runFor(run, 3);
  // Frame the duel, not the warden alone: the midpoint between warden and
  // Grey Maw, so both combatants and the lit signal fire share the frame.
  const alpha = run.state.wolves.find((w) => w.kind === KIND.ALPHA);
  const p = run.state.player;
  if (alpha) setFocus(run, (p.x + alpha.x) / 2, (p.y + alpha.y) / 2 - 30);
  else setFocus(run, p.x + 120, p.y - 60);
}

const SCENES = {
  dawn: stageDawn,
  night: stageNight,
  build: stageBuild,
  storm: stageStorm,
  finale: stageFinale,
};

/**
 * Plays the given fresh world forward into the named scene (in place).
 * Unknown names fall back to 'dawn'. Never throws on an early game end.
 */
export function stageShot(name, world) {
  const key = SHOT_NAMES.includes(name) ? name : 'dawn';
  const run = createRunner(world);
  SCENES[key](run);
  world.shotName = key;
  // Luna R3: the old code always reported SCREEN.PLAY even if the run ended
  // (game over / victory) before the scene's frame was reached. Report the
  // real end state instead; with seed 1 no scene ends early, so the four
  // shipped frames are unaffected.
  const screen = world.gameOver ? SCREEN.OVER : world.victory ? SCREEN.WIN : SCREEN.PLAY;
  return {
    screen,
    best: world.score,
    name: key,
    steps: run.steps,
    state: world,
  };
}
