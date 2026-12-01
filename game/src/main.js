// game/src/main.js
// EMBERFALL — Five Nights on Cinder Isle. Browser entry point.
// Two modes: ?shot=<name>&seed=<n> stages a deterministic screenshot and stops;
// otherwise the playable game runs with a title / play / over / win state machine.
import { createWorld } from './world.js';
import { step, autopilot } from './sim.js';
import { render, drawTitle, drawGameOver, drawVictory, SCREEN, camera, CAMERA_ZOOM, craftHit, titleHit } from './render.js';
import { stageShot } from './shots.js';
import { createInput } from './input.js';
import { sfx, toggleMute, fireCrackle, isMuted } from './audio.js';
import { STRUCTURE, RECIPES } from './config.js';

const PLAY_SEED = 1;
const MAX_FRAME_DT = 0.05;
const MAX_DPR = 2;
const CRACKLE_RANGE = 300;
const WOLF_NEAR_RANGE = 450;
const STATUS_INTERVAL_MS = 1000;
const SETTLE_FRAMES = 3;
const SETTLE_DELAY_MS = 50;
const SOUND_GAP = { chop: 0.3, hit: 0.25, craft: 0.3, eat: 0.3 };

const SHOT_DESCRIPTIONS = {
  dawn: 'Day 3 dawn at the shore: the warden fishes at the pond edge in the morning light.',
  night: 'Night 3: wolves close on the lit campfire and the warden fights in the firelight.',
  build: 'Crafting in the pinewood: the craft menu is open over the warden at work.',
  storm: 'Night 3: cold rain falls, the fire fights to stay lit and wolves circle.',
};

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const helpEl = document.getElementById('help');
const params = new URLSearchParams(window.location.search);

let dpr = 1;
let width = 0;
let height = 0;

// ---------- helpers ----------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function playSfx(name) {
  if (sfx && typeof sfx[name] === 'function') sfx[name]();
}

function parseSeed(raw) {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : 1;
}

function resize() {
  dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
  width = Math.max(1, window.innerWidth);
  height = Math.max(1, window.innerHeight);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
}

function beginFrame() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
}

const titleExtras = { menu: null, mouseX: -1, mouseY: -1 };
function view(now = 0) {
  return { width, height, time: now / 1000, muted: isMuted(), menu: titleExtras.menu, mouseX: titleExtras.mouseX, mouseY: titleExtras.mouseY };
}

function isLitFire(s) {
  return s.lit && STRUCTURE[s.kind] && STRUCTURE[s.kind].warmRadius > 0;
}

function distToNearestLitFire(state) {
  const p = state.player;
  let best = Infinity;
  for (const s of state.structures) {
    if (!isLitFire(s)) continue;
    best = Math.min(best, Math.hypot(s.x - p.x, s.y - p.y));
  }
  return best;
}

function wolvesNear(state) {
  const p = state.player;
  return state.wolves.filter((w) => Math.hypot(w.x - p.x, w.y - p.y) <= WOLF_NEAR_RANGE).length;
}

// ---------- shot mode ----------

function runShot(name) {
  if (helpEl) helpEl.style.display = 'none'; // staged frames never carry the DOM help bar (Neon R5f fix)
  const seed = parseSeed(params.get('seed'));
  const world = createWorld(seed);
  const result = stageShot(name, world);
  const key = result.name || 'dawn';
  const paint = () => {
    resize();
    beginFrame();
    render(ctx, world, view(performance.now()));
  };
  window.addEventListener('resize', paint);
  paint();
  let frames = 0;
  const settle = () => {
    frames += 1;
    paint(); // render only: the sim is NOT stepped while flames settle
    if (frames < SETTLE_FRAMES) {
      setTimeout(settle, SETTLE_DELAY_MS);
      return;
    }
    setStatus(`${SHOT_DESCRIPTIONS[key]} (seed ${seed}, day ${world.day} ${world.phase}, score ${result.best})`);
    window.__shotReady = true;
  };
  setTimeout(settle, SETTLE_DELAY_MS);
}

// ---------- play mode ----------

function runGame() {
  const inputCtl = createInput();
  const autoplay = params.get('autoplay') === '1';
  let state = createWorld(PLAY_SEED);
  // Human sessions unlock the round-5 interactions (timed fishing, plots,
  // snares, fire feeding, prey hunting, mouse placement). The headless
  // autopilot and the staged shots never set it — their sim stays legacy.
  if (!autoplay) state.humanDriven = true;
  let screen = SCREEN.TITLE;
  const titleMenu = { sel: 0, page: 'main' };
  titleExtras.menu = titleMenu;
  let pendingCraft = null;
  let prevMouseDown = false;
  let last = performance.now();
  let lastStatusAt = 0;
  let prevWaveBannerT = 0;
  let endSoundPlayed = false;
  const soundClock = { chop: 0, hit: 0, craft: 0, eat: 0 };

  function freshRun() {
    state = createWorld(PLAY_SEED);
    if (!autoplay) state.humanDriven = true;
    prevWaveBannerT = 0;
    endSoundPlayed = false;
    screen = SCREEN.PLAY;
  }

  function startFromTitle() {
    if (state.gameOver || state.victory) freshRun();
    else screen = SCREEN.PLAY;
  }

  function announceMute() {
    setStatus(isMuted() ? 'Sound off' : 'Sound on');
  }

  function cueSound(name, active) {
    if (!active || soundClock[name] > 0) return;
    soundClock[name] = SOUND_GAP[name];
    playSfx(name);
  }

  function playInputSounds(input, dt) {
    for (const key of Object.keys(soundClock)) soundClock[key] = Math.max(0, soundClock[key] - dt);
    cueSound('chop', Boolean(input.action));
    cueSound('hit', Boolean(input.attack));
    cueSound('craft', Boolean(input.craft));
    cueSound('eat', Boolean(input.eat));
  }

  function checkRunEnd() {
    if (state.victory) {
      screen = SCREEN.WIN;
      if (!endSoundPlayed) playSfx('victory');
    } else if (state.gameOver) {
      screen = SCREEN.OVER;
      if (!endSoundPlayed) playSfx('hurt');
    } else {
      return;
    }
    endSoundPlayed = true;
    fireCrackle(0);
    setStatus(state.victory ? `Rescued! Final score ${state.score}` : `${state.deathReason || 'You fell.'} Score ${state.score}`);
  }

  function updateStatus(now) {
    if (now - lastStatusAt < STATUS_INTERVAL_MS) return;
    lastStatusAt = now;
    const p = state.player;
    setStatus(
      `Day ${state.day} ${state.phase} — HP ${Math.round(p.hp)}, hunger ${Math.round(p.hunger)}, score ${state.score}, ${wolvesNear(state)} wolves near`
    );
  }

  function updatePlay(input, dt, now) {
    if (input.mutePressed) {
      toggleMute();
      announceMute();
    }
    if (input.craftMenuPressed) state.craftMenu = !state.craftMenu;
    // Workbench interactions (R5e): while the bench is open, number keys
    // SELECT a recipe instead of crafting, clicks drive the bench, and the
    // swing/gather keys rest — the world keeps moving regardless.
    if (state.craftMenu) {
      if (input.craft) {
        const idx = Object.keys(RECIPES).indexOf(input.craft);
        if (idx >= 0) state.craftSel = idx;
        input.craft = null;
      }
      if (input.mouseDown && !prevMouseDown) {
        const hit = craftHit({ width, height }, input.mouseX, input.mouseY);
        if (hit?.type === 'row') state.craftSel = hit.i;
        else if (hit?.type === 'craft') pendingCraft = Object.keys(RECIPES)[state.craftSel || 0];
        else if (hit?.type === 'close') state.craftMenu = false;
      }
      input.attack = false;
      input.action = false;
    }
    if (pendingCraft) { input.craft = pendingCraft; pendingCraft = null; }
    // Mouse aim → world coordinates, so structure crafts land where the
    // player points (sim validates range/terrain and falls back cleanly).
    if (!autoplay) {
      const wv = { width: width / CAMERA_ZOOM, height: height / CAMERA_ZOOM };
      const cam = camera(state, wv);
      input.placeX = cam.x + input.mouseX / CAMERA_ZOOM;
      input.placeY = cam.y + input.mouseY / CAMERA_ZOOM;
    }
    const control = autoplay ? autopilot(state) : input;
    step(state, control, dt);
    playInputSounds(control, dt);
    const bannerT = state.waveBannerT || 0;
    if (prevWaveBannerT <= 0 && bannerT > 0) playSfx('growl');
    prevWaveBannerT = bannerT;
    checkRunEnd();
    if (screen !== SCREEN.PLAY) return;
    fireCrackle(1 - Math.min(1, distToNearestLitFire(state) / CRACKLE_RANGE));
    updateStatus(now);
  }

  function draw(now) {
    const v = view(now);
    if (screen === SCREEN.TITLE) {
      drawTitle(ctx, v);
      return;
    }
    render(ctx, state, v);
    if (screen === SCREEN.OVER) drawGameOver(ctx, state, v);
    else if (screen === SCREEN.WIN) drawVictory(ctx, state, v);
  }

  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, MAX_FRAME_DT);
    last = now;
    const input = inputCtl.poll();
    titleExtras.mouseX = input.mouseX; titleExtras.mouseY = input.mouseY;
    beginFrame();
    if (screen === SCREEN.PLAY) {
      updatePlay(input, dt, now);
    } else {
      fireCrackle(0);
      if (screen !== SCREEN.TITLE) step(state, null, dt); // let particles fade behind the overlay
    }
    prevMouseDown = input.mouseDown;
    if (helpEl) helpEl.style.display = (state.craftMenu || screen === SCREEN.TITLE) ? 'none' : '';
    draw(now);
    requestAnimationFrame(frame);
  }

  function activateTitleItem(i) {
    if (i === 0) startFromTitle();
    else if (i === 1) titleMenu.page = 'how';
    else if (i === 2) { toggleMute(); announceMute(); }
  }

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    switch (e.code) {
      case 'ArrowDown':
      case 'KeyS':
        if (screen === SCREEN.TITLE && titleMenu.page === 'main') { e.preventDefault(); titleMenu.sel = (titleMenu.sel + 1) % 3; }
        break;
      case 'ArrowUp':
      case 'KeyW':
        if (screen === SCREEN.TITLE && titleMenu.page === 'main') { e.preventDefault(); titleMenu.sel = (titleMenu.sel + 2) % 3; }
        break;
      case 'Enter':
      case 'NumpadEnter':
      case 'Space':
        if (screen === SCREEN.TITLE) {
          e.preventDefault();
          if (titleMenu.page === 'how') titleMenu.page = 'main';
          else activateTitleItem(titleMenu.sel);
        } else if (screen === SCREEN.PLAY && state.craftMenu && e.code !== 'Space') {
          pendingCraft = Object.keys(RECIPES)[state.craftSel || 0];
        } else if ((screen === SCREEN.OVER || screen === SCREEN.WIN) && e.code !== 'Space') {
          freshRun();
        }
        break;
      case 'KeyR':
        freshRun();
        break;
      case 'Escape':
        if (screen === SCREEN.TITLE && titleMenu.page === 'how') {
          titleMenu.page = 'main';
        } else if (screen === SCREEN.PLAY && state.craftMenu) {
          state.craftMenu = false;
        } else if (screen !== SCREEN.TITLE) {
          state.craftMenu = false;
          screen = SCREEN.TITLE;
          fireCrackle(0);
        }
        break;
      case 'KeyM':
        if (screen !== SCREEN.PLAY) {
          toggleMute();
          announceMute();
        }
        break;
      default:
        break;
    }
  });

  canvas.addEventListener('click', (e) => {
    if (screen === SCREEN.TITLE) {
      const hit = titleHit(e.offsetX ?? 0, e.offsetY ?? 0);
      if (hit === -2) titleMenu.page = 'main';
      else if (hit >= 0) { titleMenu.sel = hit; activateTitleItem(hit); }
    }
    else if (screen === SCREEN.OVER || screen === SCREEN.WIN) freshRun();
  });

  window.addEventListener('resize', resize);
  inputCtl.attach(canvas);
  resize();
  setStatus('EMBERFALL — click or press Enter to begin. Survive five nights on Cinder Isle.');
  requestAnimationFrame((now) => {
    last = now;
    frame(now);
  });
}

// ---------- boot ----------

const shotName = params.get('shot');
if (shotName !== null) runShot(shotName);
else runGame();
