// EMBERFALL — world generation and shared state helpers.
// Every random choice flows through the seeded RNG, so the same seed always builds the same island.
import { WORLD, ZONES, CAMP, STRUCTURE, ITEM_KINDS, TOTAL_NIGHTS, PREY, PLOT } from './config.js';
import { RNG, mulberry32, clamp, dist } from './random.js';

export const KIND = Object.freeze({
  PINE: 'pine',
  STUMP: 'stump',
  ROCK: 'rock',
  BUSH: 'bush',
  FISH: 'fish',
  RUIN: 'ruin',
  CAMPFIRE: 'campfire',
  PALISADE: 'palisade',
  SIGNAL_FIRE: 'signalFire',
  WOLF: 'wolf',
  ALPHA: 'alpha',
  RABBIT: 'rabbit',
});

const CAMP_CLEARANCE = 140;
const STARTER_PINE_DIST = 200;
const PINEWOOD_MARGIN = 60;
const ZONE_MARGIN = 40;
const WORLD_MARGIN = 40;
const ENTITY_GAP = 14; // keeps sprites from touching so the player can walk between them
const MAX_TRIES = 600;
const EVENT_CAP = 30;
const POND_RADII = { rx: 260, ry: 170 };
const STARTER_FIRE_OFFSET = { x: 60, y: 0 };
const STARTER_FIRE_FUEL = 60;

const OBJECTIVE_PLANS = {
  1: [
    ['chop', 'Chop 6 wood', 6],
    ['campfire', 'Build a campfire before nightfall', 1],
    ['survive', 'Survive night 1', 1],
  ],
  2: [
    ['stone', 'Gather 4 stone', 4],
    ['palisade', 'Build a palisade', 1],
    ['survive', 'Survive night 2', 1],
  ],
  3: [
    ['fish', 'Catch 3 fish', 3],
    ['cook', 'Cook 2 fish', 2],
    ['survive', 'Survive night 3 (rain)', 1],
  ],
  4: [
    ['ember', 'Gather 3 embers', 3],
    ['spear', 'Craft a spear', 1],
    ['survive', 'Survive night 4', 1],
  ],
  5: [
    ['signalFire', 'Build the signal fire', 1],
    ['survive', 'Survive night 5 — the Grey Maw', 1],
  ],
};

// ---------- geometry ----------

function insetRect(rect, margin) {
  return { x: rect.x + margin, y: rect.y + margin, w: rect.w - margin * 2, h: rect.h - margin * 2 };
}

function rectCentre(rect) {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

function insideRect(rect, x, y, pad = 0) {
  return x >= rect.x - pad && x <= rect.x + rect.w + pad && y >= rect.y - pad && y <= rect.y + rect.h + pad;
}

function insideEllipse(ellipse, x, y, pad = 0) {
  const dx = (x - ellipse.x) / (ellipse.rx + pad);
  const dy = (y - ellipse.y) / (ellipse.ry + pad);
  return dx * dx + dy * dy <= 1;
}

const WORLD_RECT = insetRect({ x: 0, y: 0, w: WORLD.width, h: WORLD.height }, WORLD_MARGIN);

// ---------- seeding ----------

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normaliseSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return Math.floor(seed) >>> 0;
  if (seed === undefined || seed === null) return 1;
  return hashString(String(seed));
}

// ---------- placement ----------

function createPond() {
  const centre = rectCentre(ZONES.shore);
  return { x: centre.x, y: centre.y, rx: POND_RADII.rx, ry: POND_RADII.ry };
}

function clearOfCamp(x, y) {
  return dist(x, y, CAMP.x, CAMP.y) >= CAMP_CLEARANCE;
}

function overlapsAny(placed, x, y, radius) {
  return placed.some((p) => dist(p.x, p.y, x, y) < p.radius + radius + ENTITY_GAP);
}

function samplePoint(rng, rect) {
  return { x: rng.range(rect.x, rect.x + rect.w), y: rng.range(rect.y, rect.y + rect.h) };
}

function isSpotFree(gen, x, y, radius, isAllowed) {
  if (!insideRect(WORLD_RECT, x, y)) return false;
  if (!clearOfCamp(x, y)) return false;
  if (overlapsAny(gen.placed, x, y, radius)) return false;
  return !isAllowed || isAllowed(x, y);
}

function tryPlace(gen, rect, radius, isAllowed) {
  for (let i = 0; i < MAX_TRIES; i++) {
    const p = samplePoint(gen.rng, rect);
    if (isSpotFree(gen, p.x, p.y, radius, isAllowed)) {
      gen.placed.push({ x: p.x, y: p.y, radius });
      return p;
    }
  }
  return null;
}

function scatter(gen, count, rect, radius, makeEntity, isAllowed) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const p = tryPlace(gen, rect, radius, isAllowed);
    if (p) out.push(makeEntity(p));
  }
  return out;
}

function withIds(list) {
  return list.map((entity, i) => ({ id: i + 1, ...entity }));
}

// ---------- entity factories ----------

const makePine = (p) => ({ kind: KIND.PINE, x: p.x, y: p.y, radius: 18, hp: 3 });
const makeRock = (p) => ({ kind: KIND.ROCK, x: p.x, y: p.y, radius: 20, hp: 3 });
const makeBush = (p) => ({ kind: KIND.BUSH, x: p.x, y: p.y, radius: 16, hp: 1, berries: 3 });
const makeFishSpot = (p) => ({ kind: KIND.FISH, x: p.x, y: p.y, radius: 22, fish: 5 });
const makeRuin = (p) => ({ kind: KIND.RUIN, x: p.x, y: p.y, radius: 26, embers: 4 });

function createStarterCampfire() {
  return {
    id: 1,
    kind: KIND.CAMPFIRE,
    x: CAMP.x + STARTER_FIRE_OFFSET.x,
    y: CAMP.y + STARTER_FIRE_OFFSET.y,
    hp: STRUCTURE.campfire.hp,
    fuel: STARTER_FIRE_FUEL,
    lit: true,
  };
}

// The only entities allowed inside the camp clearing: two pines so the first wood is close by.
function placeStarterPines(gen) {
  const baseAngles = [-2.3, 2.4]; // west side, away from the starter fire on the east
  return baseAngles.map((base) => {
    const angle = base + gen.rng.range(-0.25, 0.25);
    const p = { x: CAMP.x + Math.cos(angle) * STARTER_PINE_DIST, y: CAMP.y + Math.sin(angle) * STARTER_PINE_DIST };
    gen.placed.push({ x: p.x, y: p.y, radius: 18 });
    return makePine(p);
  });
}

function outsideWater(pond, pad) {
  return (x, y) => !insideEllipse(pond, x, y, pad);
}

function placeRuins(gen) {
  return scatter(gen, 3, insetRect(ZONES.ruins, 30), 26, makeRuin);
}

function placeFishSpots(gen) {
  const inDeepWater = (x, y) => insideEllipse(gen.pond, x, y, -50);
  const bounds = { x: gen.pond.x - gen.pond.rx, y: gen.pond.y - gen.pond.ry, w: gen.pond.rx * 2, h: gen.pond.ry * 2 };
  return scatter(gen, 3, bounds, 22, makeFishSpot, inDeepWater);
}

function placePinewood(gen) {
  return scatter(gen, 26, insetRect(ZONES.pinewood, PINEWOOD_MARGIN), 18, makePine);
}

function placeStrayPines(gen) {
  const dry = outsideWater(gen.pond, 38);
  const allowed = (x, y) => !insideRect(ZONES.pinewood, x, y) && !insideRect(ZONES.ruins, x, y, 18) && dry(x, y);
  return scatter(gen, 8, WORLD_RECT, 18, makePine, allowed);
}

function placeQuarryRocks(gen) {
  return scatter(gen, 14, insetRect(ZONES.quarry, ZONE_MARGIN), 20, makeRock);
}

function placeStrayRocks(gen) {
  const dry = outsideWater(gen.pond, 40);
  const allowed = (x, y) => !insideRect(ZONES.quarry, x, y) && !insideRect(ZONES.ruins, x, y, 20) && dry(x, y);
  return scatter(gen, 4, WORLD_RECT, 20, makeRock, allowed);
}

function placeBushes(gen) {
  return scatter(gen, 12, insetRect(ZONES.thicket, ZONE_MARGIN), 16, makeBush);
}

// Constrained placements go first so they never run out of room.
function generateEntities(gen) {
  const starterPines = placeStarterPines(gen);
  const ruins = placeRuins(gen);
  const fishSpots = placeFishSpots(gen);
  const pinewood = placePinewood(gen);
  const bushes = placeBushes(gen);
  const quarryRocks = placeQuarryRocks(gen);
  const strayPines = placeStrayPines(gen);
  const strayRocks = placeStrayRocks(gen);
  return {
    trees: withIds([...starterPines, ...pinewood, ...strayPines]),
    rocks: withIds([...quarryRocks, ...strayRocks]),
    bushes: withIds(bushes),
    fishSpots: withIds(fishSpots),
    ruins: withIds(ruins),
  };
}

// ---------- state ----------

function createPlayer() {
  return {
    x: CAMP.x,
    y: CAMP.y,
    hp: 100,
    hunger: 100,
    facing: 1,
    attackCooldown: 0,
    hasSpear: false,
    hasTorch: false,
    torchLit: false,
    warm: true,
  };
}

function createInventory() {
  return { wood: 0, stone: 0, flint: 0, berry: 0, fish: 0, cookedFish: 0, ember: 0, meat: 0, cookedMeat: 0 };
}

// ---------- round 5: prey, farm plots (separate RNG stream) ----------
// Everything in this block draws from preyRng (mulberry32(seed ^ const)),
// NEVER from state.rng: the legacy seeded stream decides trees, wolves and
// gather rolls, and the verified autopilot scores ride on it staying put.

export function spawnPrey(preyRng, pond, count) {
  const out = [];
  for (let n = 0; n < count; n++) {
    for (let tries = 0; tries < 80; tries++) {
      const a = preyRng.range(0, Math.PI * 2);
      const r = preyRng.range(PREY.spawnMinCampDist, PREY.spawnMaxCampDist);
      const x = clamp(CAMP.x + Math.cos(a) * r, 60, WORLD.width - 60);
      const y = clamp(CAMP.y + Math.sin(a) * r, 60, WORLD.height - 60);
      const dx = (x - pond.x) / (pond.rx + 46), dy = (y - pond.y) / (pond.ry + 46);
      if (dx * dx + dy * dy <= 1) continue; // never in the water
      out.push({
        id: n + 1, kind: KIND.RABBIT, x, y, homeX: x, homeY: y,
        hp: PREY.hp, mode: 'pause', modeT: preyRng.range(0, PREY.idlePauseSec),
        dirX: 0, dirY: 0, hopSeed: preyRng.range(0, 100),
      });
      break;
    }
  }
  return out;
}

// Three tilled soil patches at fixed polar offsets from the camp (Carbon's
// deterministic placement — no RNG at all, so nothing can shift).
function createPlots() {
  return [25, 60, 95].map((deg, i) => {
    const a = (deg * Math.PI) / 180;
    return {
      id: i + 1,
      x: Math.round(CAMP.x + Math.cos(a) * PLOT.distFromCamp),
      y: Math.round(CAMP.y + Math.sin(a) * PLOT.distFromCamp),
      radius: 15, stage: 0, growth: 0,
    };
  });
}

export function createWorld(seed) {
  const safeSeed = normaliseSeed(seed);
  const rng = new RNG(safeSeed);
  const pond = createPond();
  const campfire = createStarterCampfire();
  const gen = { rng, pond, placed: [{ x: campfire.x, y: campfire.y, radius: STRUCTURE.campfire.radius }] };
  const entities = generateEntities(gen);
  const preyRng = new RNG((safeSeed ^ 0x9e3779b9) >>> 0);

  return {
    seed: safeSeed,
    rng,
    preyRng,
    time: 0,
    day: 1,
    phase: 'day',
    timeInPhase: 0,
    weather: { rain: 0 },
    pond,
    player: createPlayer(),
    inventory: createInventory(),
    ...entities,
    structures: [campfire],
    prey: spawnPrey(preyRng, pond, PREY.count),
    plots: createPlots(),
    snares: [],
    fishing: null,
    preyRespawnT: 0,
    wolves: [],
    particles: [],
    popups: [],
    floaters: [],
    events: [{ time: 0, text: 'You wash ashore on Cinder Isle. Five nights until rescue.' }],
    objectives: objectivesForDay(1),
    score: 0,
    kills: 0,
    gathered: 0,
    crafted: 0,
    nightsSurvived: 0,
    gameOver: false,
    victory: false,
    victoryTime: 0,
    wave: 0,
    waveBanner: '',
    waveBannerT: 0,
    stats: { chops: 0, fishes: 0, crafts: 0, cooks: 0, nights: 0 },
  };
}

// ---------- shared helpers ----------

export function objectivesForDay(day) {
  const d = clamp(Math.floor(Number(day)) || 1, 1, TOTAL_NIGHTS);
  return OBJECTIVE_PLANS[d].map(([id, text, target]) => ({ id, text, done: false, progress: 0, target }));
}

export function totalItems(state) {
  return ITEM_KINDS.reduce((sum, kind) => sum + (state.inventory[kind] || 0), 0);
}

function isHeatSource(structure) {
  return structure.lit && (structure.kind === KIND.CAMPFIRE || structure.kind === KIND.SIGNAL_FIRE);
}

export function isWarm(state) {
  const { player } = state;
  if (player.torchLit) return true;
  return state.structures.some(
    (s) => isHeatSource(s) && dist(s.x, s.y, player.x, player.y) <= STRUCTURE[s.kind].warmRadius
  );
}

export function nearestOf(list, x, y) {
  let best = null;
  let bestDist = Infinity;
  for (const entity of list) {
    const d = dist(entity.x, entity.y, x, y);
    if (d < bestDist) {
      best = entity;
      bestDist = d;
    }
  }
  return best ? { entity: best, dist: bestDist } : null;
}

export function nextIdFor(list) {
  return list.reduce((max, e) => Math.max(max, e.id || 0), 0) + 1;
}

export function logEvent(state, text) {
  state.events.push({ time: state.time, text });
  if (state.events.length > EVENT_CAP) state.events.splice(0, state.events.length - EVENT_CAP);
}
