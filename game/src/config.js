// EMBERFALL — tuning constants. Single source of truth for world, sim and render.
export const WORLD = { width: 2400, height: 1800 };
export const TOTAL_NIGHTS = 5;
export const DAY_LENGTH_SEC = 90;
export const NIGHT_LENGTH_SEC = 60;

// Zones (rectangles in world coordinates). Each zone has its own look and resource.
export const ZONES = {
  pinewood: { x: 80, y: 80, w: 900, h: 700, label: 'Pinewood' },
  thicket: { x: 1420, y: 80, w: 900, h: 700, label: 'Berry Thicket' },
  quarry: { x: 1420, y: 1020, w: 900, h: 700, label: 'Stone Quarry' },
  shore: { x: 80, y: 1020, w: 900, h: 700, label: 'The Shore' },
  ruins: { x: 980, y: 680, w: 440, h: 440, label: 'Ashen Ruins' },
};
export const CAMP = { x: 1200, y: 900 }; // starting camp, centre of the map

export const PLAYER = {
  radius: 16,
  speed: 190,
  maxHealth: 100,
  maxHunger: 100,
  hungerDrainPerSec: 0.38, // ~4.5 minutes of daylight per full belly (tuned: 0.55 starved the autopilot on day 2)
  hungerDamagePerSec: 2.0, // HP lost while starving
  coldDamagePerSec: 3.0, // HP lost at night away from fire
  attackDamage: 22, // bare hands
  attackDamageSpear: 55,
  attackRange: 46,
  attackCooldownSec: 0.45,
  regenPerSec: 2.0, // HP recovered while fed (hunger > 60) and warm — see sim.js updateVitals
  carryCapacity: 48, // total items across all types
};

// Items. `slot` order is the HUD inventory order.
export const ITEMS = {
  wood: { name: 'Wood', slot: 0 },
  stone: { name: 'Stone', slot: 1 },
  flint: { name: 'Flint', slot: 2 },
  berry: { name: 'Berries', slot: 3, food: 18 },
  fish: { name: 'Raw Fish', slot: 4, food: 10 },
  cookedFish: { name: 'Cooked Fish', slot: 5, food: 34 },
  ember: { name: 'Ember', slot: 6 },
  meat: { name: 'Raw Meat', slot: 7, food: 8 },
  cookedMeat: { name: 'Cooked Meat', slot: 8, food: 30 },
};
export const ITEM_KINDS = Object.keys(ITEMS);

// Crafting recipes. Costs are spent on craft; trade-offs are the point:
// wood spent on a torch cannot become palisade; embers are the win condition.
export const RECIPES = {
  campfire: { name: 'Campfire', cost: { wood: 5, stone: 3 }, desc: 'Warmth + cooks fish nearby' },
  torch: { name: 'Torch', cost: { wood: 2, flint: 1 }, desc: 'Light that follows you at night' },
  spear: { name: 'Spear', cost: { wood: 3, flint: 1 }, desc: '+damage, +reach in fights' },
  palisade: { name: 'Palisade', cost: { wood: 8 }, desc: 'A wall wolves must chew through' },
  signalFire: { name: 'Signal Fire', cost: { wood: 10, stone: 5, ember: 3 }, desc: 'Light it on night 5 to win' },
  snare: { name: 'Snare Trap', cost: { wood: 3, flint: 1 }, desc: 'Place it — rabbits wander in, meat waits' },
};

export const WOLF = {
  radius: 15,
  speed: 132,
  hp: 42,
  damage: 9,
  attackRange: 30,
  attackCooldownSec: 0.9,
  // Night n (1-based) spawns 2 + n wolves, speed/hp grow slightly.
  countForNight: (night) => 2 + night,
  hpForNight: (night) => 42 + (night - 1) * 9,
  speedForNight: (night) => 132 + (night - 1) * 7,
};
export const ALPHA = {
  name: 'Grey Maw',
  radius: 24,
  speed: 150,
  hp: 220,
  damage: 18,
  attackRange: 40,
  attackCooldownSec: 1.1,
};

export const STRUCTURE = {
  campfire: { radius: 26, hp: 200, warmRadius: 210, fuelBurnPerSec: 0.5, maxFuel: 100 },
  palisade: { radius: 22, hp: 200 },
  signalFire: { radius: 30, hp: 200, warmRadius: 260, fuelBurnPerSec: 0.4, maxFuel: 100 },
};

export const WEATHER = {
  // Rain on night 3: unprotected campfires lose fuel fast; torches flicker.
  rainNight: 3,
  rainFuelDrainPerSec: 2.2,
};

// Round 5 systems (bench tuning, Carbon 1 Dec): prey, farming, snares,
// fishing timing, fire feeding. New fauna runs on its own RNG stream
// (state.preyRng) so the legacy seeded sim — and its scores — never shift.
export const PREY = {
  kind: 'rabbit',
  count: 6,
  radius: 11,
  hp: 18,
  spookRadius: 140,
  fleeBurstSpeed: 205,
  fleeBurstSec: 0.85,
  trotSpeed: 95,
  trotSec: 0.65,
  idleSpeed: 40,
  idleHopSec: 0.6,
  idlePauseSec: 1.4,
  respawnSec: 60,
  spawnMinCampDist: 320,
  spawnMaxCampDist: 720,
  respawnMinPlayerDist: 420,
};
export const PLOT = { count: 3, distFromCamp: 118, growthSec: 85, yieldBerries: 3, nightGrowthRate: 0.5 };
export const SNARE = {
  maxActive: 3,
  armSec: 10,
  snapRadius: 22,
  lureRadius: 135,
  pitySec: 50,
  pityRange: 300,
  durability: 3,
};
export const FISHING = { waitMinSec: 1.5, waitMaxSec: 4.0, windowSec: 0.8, cooldownSec: 1.0 };
export const FUEL_PER_WOOD = 25;
export const PLACE_RANGE = 260;

// Ember palette — HUD uses the same art as the world.
export const PALETTE = {
  parchment: '#f2e3c2',
  parchmentDark: '#d8c49a',
  ink: '#241a12',
  ember: '#ff7a2f',
  emberDeep: '#c33d12',
  leaf: '#4d7a3a',
  pine: '#2c5233',
  night: '#0d1526',
  water: '#2f6f8f',
  stone: '#8d8d94',
  blood: '#a31621',
  gold: '#f5b942',
};
