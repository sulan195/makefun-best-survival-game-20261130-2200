// Headless gameplay simulation: autopilot plays full 5-night games in Node
// (sim.js is pure logic, no DOM). Usage: node scripts/simulate.mjs [seeds...]
// Prints per-night metrics and a verdict: victory / game over / stall.
// This is the measurable AI gameplay simulation required before submit.
import { createWorld } from '../game/src/world.js';
import { step, autopilot } from '../game/src/sim.js';
import { TOTAL_NIGHTS, DAY_LENGTH_SEC, NIGHT_LENGTH_SEC } from '../game/src/config.js';

const DT = 1 / 30;
const seeds = process.argv.slice(2).map(Number).filter((n) => Number.isFinite(n));
if (seeds.length === 0) seeds.push(1, 7);

let allOk = true;
for (const seed of seeds) {
  const state = createWorld(seed);
  const perNight = [];
  let steps = 0;
  let lastDay = 1;
  let lastPhase = 'day';
  const maxSteps = (TOTAL_NIGHTS * (DAY_LENGTH_SEC + NIGHT_LENGTH_SEC) + 30) / DT;
  while (!state.gameOver && !state.victory && steps < maxSteps) {
    const input = autopilot(state);
    step(state, input, DT);
    steps += 1;
    if (state.day !== lastDay || state.phase !== lastPhase) {
      perNight.push({
        day: lastDay, phase: lastPhase,
        hp: Math.round(state.player.hp), hunger: Math.round(state.player.hunger),
        kills: state.kills, gathered: state.gathered, crafted: state.crafted,
        structures: state.structures.length, wolves: state.wolves.length,
        wood: state.inventory.wood, stone: state.inventory.stone,
        fish: state.inventory.fish, cookedFish: state.inventory.cookedFish,
        ember: state.inventory.ember,
      });
      lastDay = state.day;
      lastPhase = state.phase;
    }
  }
  const seconds = (steps * DT).toFixed(1);
  const outcome = state.victory ? 'VICTORY' : state.gameOver ? 'GAME OVER' : 'STALL/TIMEOUT';
  if (outcome === 'STALL/TIMEOUT') allOk = false;
  console.log(`\n=== seed ${seed}: ${outcome} after ${seconds}s sim (${steps} steps) ===`);
  console.log(`final: day ${state.day} ${state.phase}, hp ${Math.round(state.player.hp)}, hunger ${Math.round(state.player.hunger)}, kills ${state.kills}, gathered ${state.gathered}, crafted ${state.crafted}, score ${state.score}`);
  for (const row of perNight) console.log(JSON.stringify(row));
  // Sanity invariants that must hold in every run:
  const inv = [];
  if (state.player.hp < 0 || state.player.hp > 100) inv.push('hp out of range');
  if (state.player.hunger < 0 || state.player.hunger > 100) inv.push('hunger out of range');
  if (Number.isNaN(state.player.x) || Number.isNaN(state.player.y)) inv.push('player NaN position');
  if (state.wolves.some((w) => Number.isNaN(w.x) || Number.isNaN(w.y))) inv.push('wolf NaN position');
  if (inv.length > 0) { allOk = false; console.log('INVARIANT FAIL:', inv.join('; ')); }
  else console.log('invariants: OK');
}
console.log(allOk ? '\nSIMULATION: PASS' : '\nSIMULATION: ISSUES FOUND');
process.exitCode = allOk ? 0 : 1;
