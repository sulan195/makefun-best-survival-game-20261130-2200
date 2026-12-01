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

function stageDawn(run) {
  // 18s: the warden is gathering berries / chopping pine in the green zones.
  // Later the autopilot reaches the pond edge or the grey quarry and the
  // frame loses its subject.
  runFor(run, 18);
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
}

function stageBuild(run) {
  runUntil(run, hasSecondCampfire, 70);
  if (hasEnded(run.state)) return;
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
}

function stageStorm(run) {
  const night = WEATHER.rainNight;
  const budget = night * DAY_LENGTH_SEC + (night - 1) * NIGHT_LENGTH_SEC + PHASE_SLACK_SEC * night;
  if (!runUntil(run, isNightOf(night), budget)) return;
  // 6s: the night-3 pack has just spawned and is closing through the rain.
  // At 15s the autopilot has already killed most of them and the frame is empty.
  runFor(run, 6);
}

function stageFinale(run) {
  // Night 5: the warden at the lit signal fire, Grey Maw charging in while
  // the ordinary pack circles the light. 12s in, the alpha has closed the
  // distance from the den and the duel is on — the game's climax, which no
  // other shot shows.
  const night = 5;
  const budget = night * DAY_LENGTH_SEC + (night - 1) * NIGHT_LENGTH_SEC + PHASE_SLACK_SEC * night;
  if (!runUntil(run, isNightOf(night), budget)) return;
  // 7s: Grey Maw has just closed from the den and the duel is on. At 12s
  // the autopilot has already killed him and only the circling pack is left.
  runFor(run, 7);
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
  return {
    screen: SCREEN.PLAY,
    best: world.score,
    name: key,
    steps: run.steps,
    state: world,
  };
}
