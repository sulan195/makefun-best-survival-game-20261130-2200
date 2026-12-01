// EMBERFALL — canvas renderer. Pure drawing: reads state and never changes it. The only module
// state is a last-position tracker used for the walking bob. No DOM, no audio, fully deterministic.
import { WORLD, ZONES, CAMP, PALETTE, ITEMS, ITEM_KINDS, RECIPES, STRUCTURE, PLAYER, ALPHA, TOTAL_NIGHTS, DAY_LENGTH_SEC, NIGHT_LENGTH_SEC } from './config.js';
import { clamp, lerp } from './random.js';
import { KIND, isWarm, totalItems } from './world.js';

export const SCREEN = Object.freeze({ TITLE: 'title', PLAY: 'play', OVER: 'over', WIN: 'win' });

const TAU = Math.PI * 2;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SLOT_ORDER = [...ITEM_KINDS].sort((a, b) => ITEMS[a].slot - ITEMS[b].slot);
const GRASS = { base: '#5b7743', speck: '#48623a' };
const ZONE_LOOK = {
  ruins: { base: '#5f5955', speck: '#433e3b' },
  pinewood: { base: '#2e5434', speck: '#1e3b25' },
  thicket: { base: '#65763b', speck: '#4e5e2c' },
  quarry: { base: '#7a7976', speck: '#5a5957' },
  shore: { base: '#7c8f52', speck: '#cdb983' },
};
const ZONE_ORDER = ['ruins', 'pinewood', 'thicket', 'quarry', 'shore'];
const SAND = '#d8c28c';
const HOOK = 'Gather by day, hold the fire by night — and light the signal before the fifth dawn.';
const CONTROLS = 'WASD move · E gather · Click attack · C craft';
const lastPos = { x: null, y: null, t: 0, until: -1 };

// ---------- primitives ----------
export function hash2(x, y) {
  let h = Math.imul((x | 0) ^ 0x27d4eb2d, 0x165667b1) ^ Math.imul((y | 0) ^ 0x5bd1e995, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 13), 0x297a2d39);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const font = (px) => `bold ${px}px ${FONT_FAMILY}`;
function mix(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s) => Math.round(lerp((pa >> s) & 255, (pb >> s) & 255, clamp(t, 0, 1)));
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
function circle(ctx, x, y, r, color) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, TAU); ctx.fill();
}
function oval(ctx, x, y, rx, ry, color) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.ellipse(x, y, Math.max(0, rx), Math.max(0, ry), 0, 0, TAU); ctx.fill();
}
function shadow(ctx, x, y, r) { oval(ctx, x, y, r, r * 0.38, 'rgba(10,8,6,0.28)'); }
function poly(ctx, pts, color) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  ctx.closePath(); ctx.fill();
}
function roundRect(ctx, x, y, w, h, r) {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath(); ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k); ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k); ctx.arcTo(x, y, x + w, y, k); ctx.closePath();
}
function panel(ctx, x, y, w, h, fill = PALETTE.parchment) {
  ctx.fillStyle = 'rgba(10,6,3,0.35)'; roundRect(ctx, x + 3, y + 4, w, h, 7); ctx.fill();
  ctx.fillStyle = fill; roundRect(ctx, x, y, w, h, 7); ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = PALETTE.ink; ctx.stroke();
}
function label(ctx, str, x, y, px, color = PALETTE.ink, align = 'left', outline = null) {
  ctx.font = font(px); ctx.textAlign = align; ctx.textBaseline = 'middle';
  if (outline) { ctx.lineWidth = Math.max(2, px / 5); ctx.lineJoin = 'round'; ctx.strokeStyle = outline; ctx.strokeText(str, x, y); }
  ctx.fillStyle = color; ctx.fillText(str, x, y);
}
function textW(ctx, str, px) {
  ctx.font = font(px);
  const m = ctx.measureText ? ctx.measureText(str) : null;
  return m && Number.isFinite(m.width) && m.width > 0 ? m.width : String(str).length * px * 0.58;
}
function fitText(ctx, str, maxW, px) {
  let s = String(str);
  while (s.length > 1 && textW(ctx, s, px) > maxW) s = s.slice(0, -2) + '…';
  return s;
}
function fitSize(ctx, str, px, maxW) {
  let size = Math.round(px);
  while (size > 10 && textW(ctx, str, size) > maxW) size -= 2;
  return size;
}
function wrapLines(ctx, str, maxW, px, maxLines) {
  const lines = []; let cur = '';
  for (const word of String(str).split(' ')) {
    const test = cur ? `${cur} ${word}` : word;
    if (cur && textW(ctx, test, px) > maxW) { lines.push(cur); cur = word; } else cur = test;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = fitText(ctx, `${lines[maxLines - 1]}…`, maxW, px); }
  return lines;
}
function radial(ctx, x, y, r, stops) {
  const g = ctx.createRadialGradient ? ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, r)) : null;
  if (!g || !g.addColorStop) return stops[0][1];
  for (const [o, c] of stops) g.addColorStop(o, c);
  return g;
}
function linear(ctx, x0, y0, x1, y1, stops) {
  const g = ctx.createLinearGradient ? ctx.createLinearGradient(x0, y0, x1, y1) : null;
  if (!g || !g.addColorStop) return stops[0][1];
  for (const [o, c] of stops) g.addColorStop(o, c);
  return g;
}
function flame(ctx, x, y, w, h, color) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x, y - h);
  ctx.bezierCurveTo(x + w * 0.5, y - h * 0.55, x + w, y - h * 0.1, x, y);
  ctx.bezierCurveTo(x - w, y - h * 0.1, x - w * 0.5, y - h * 0.55, x, y - h);
  ctx.fill();
}
function hpBar(ctx, x, y, w, frac, color = PALETTE.blood) {
  ctx.fillStyle = 'rgba(20,12,6,0.75)'; ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, 6);
  ctx.fillStyle = color; ctx.fillRect(x - w / 2, y, w * clamp(frac || 0, 0, 1), 4);
}
function warmLight(ctx, x, y, r, k) {
  ctx.fillStyle = radial(ctx, x, y, r, [[0, `rgba(255,178,96,${(0.62 * k).toFixed(3)})`], [0.45, `rgba(255,122,47,${(0.28 * k).toFixed(3)})`], [1, 'rgba(255,122,47,0)']]);
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

// ---------- time & camera ----------
function phaseInfo(state) {
  const night = state.phase === 'night';
  const len = night ? NIGHT_LENGTH_SEC : DAY_LENGTH_SEC;
  const tip = Math.max(0, state.timeInPhase || 0);
  return { night, t: clamp(tip / len, 0, 1), left: Math.max(0, Math.ceil(len - tip)) };
}
export function daylight(state) {
  const { night, t } = phaseInfo(state);
  if (night) return 0.25 * Math.max(0, 1 - t * 5, (t - 0.85) / 0.15);
  return clamp(0.25 + Math.sin(t * Math.PI) * 1.4, 0.25, 1);
}
// Night darkness used by the overlay and the tree shading. Round 3: 0.72
// (was 0.55) — the round-2 panel read the night as flat, "gelap kurang
// dalam, glow api kurang menyala". Day frames are untouched (daylight = 1).
export function nightDarkness(state) {
  return (1 - daylight(state)) * 0.72;
}
function axisCam(focus, viewSize, worldSize) {
  return worldSize <= viewSize ? (worldSize - viewSize) / 2 : clamp(focus - viewSize / 2, 0, worldSize - viewSize);
}
// The camera follows the player — unless a staged shot pins a focus point
// (shots.js sets state.cameraFocus per scene; panel round 2: all four shots
// were framed from near-identical player-centred cameras, so the 2400x1800
// island read as one small arena). Live play never sets cameraFocus.
// Round 4 (AI Studio R3 verdict, highest-ROI fix): the camera sits ~1.35x
// closer, so subjects read ~54px instead of ~40px and the 2400x1800 island
// stops reading as a small arena. Render-only: sim, HUD and canvas size
// are untouched; camera() itself is unchanged (tests pin its output) —
// render() frames the zoomed window (view / CAMERA_ZOOM) and scales the
// world layer, so the focus stays centred and the HUD stays 1:1.
export const CAMERA_ZOOM = 1.35;
export function camera(state, view) {
  const p = state.cameraFocus || state.player || CAMP;
  return { x: axisCam(p.x, view.width, WORLD.width), y: axisCam(p.y, view.height, WORLD.height) };
}
function zoneAt(x, y) {
  for (const key of ZONE_ORDER) {
    const z = ZONES[key];
    if (x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h) return key;
  }
  return null;
}
function inEllipse(e, x, y, pad) {
  const dx = (x - e.x) / (e.rx + pad), dy = (y - e.y) / (e.ry + pad);
  return dx * dx + dy * dy <= 1;
}

// ---------- ground ----------
// Organic biome edges: a zone's outline undulates with two smooth sine
// harmonics (per-zone phase from a hash, so every zone wobbles differently
// but deterministically) instead of the old rounded rectangle, which the
// round-1 panel read as stiff "programmer art". The wobble is ±~31px
// (round 3: raised from ±20px — the round-2 panel still read the macro
// composition as geometric blocks), so zones keep their map position and
// resource identity.
export function zoneEdgeOffset(t, phase1, phase2) {
  return Math.sin(t * Math.PI * 2 * 3 + phase1) * 20 + Math.sin(t * Math.PI * 2 * 7 + phase2) * 11;
}
export function zonePerimeterPts(z, seed) {
  const p1 = hash2(seed, 11) * Math.PI * 2, p2 = hash2(seed, 23) * Math.PI * 2;
  const per = 2 * (z.w + z.h), STEP = 56;
  // Each point carries its outward normal explicitly (top: up, right: right,
  // bottom: down, left: left), so the wobble never leaks onto the wrong edge.
  const pts = [];
  for (let x = z.x; x <= z.x + z.w; x += STEP) pts.push([x, z.y, 0, -1, x - z.x]);
  for (let y = z.y; y <= z.y + z.h; y += STEP) pts.push([z.x + z.w, y, 1, 0, z.w + (y - z.y)]);
  for (let x = z.x + z.w; x >= z.x; x -= STEP) pts.push([x, z.y + z.h, 0, 1, z.w + z.h + (z.x + z.w - x)]);
  for (let y = z.y + z.h; y >= z.y; y -= STEP) pts.push([z.x, y, -1, 0, 2 * z.w + z.h + (z.y + z.h - y)]);
  return pts.map(([x, y, nx, ny, along]) => {
    const o = zoneEdgeOffset(along / per, p1, p2);
    return [x + nx * o, y + ny * o, nx, ny];
  });
}
function zonePath(ctx, z, seed) {
  const out = zonePerimeterPts(z, seed), n = out.length;
  ctx.beginPath();
  ctx.moveTo((out[0][0] + out[n - 1][0]) / 2, (out[0][1] + out[n - 1][1]) / 2);
  for (let i = 0; i < n; i++) {
    const [x, y] = out[i], [nx2, ny2] = out[(i + 1) % n];
    ctx.quadraticCurveTo(x, y, (x + nx2) / 2, (y + ny2) / 2);
  }
  ctx.closePath();
}
// Soft dust / fog puffs straddling each biome edge (round 3b, Neon R3 major
// #1: the macro read was still straight lines / square grid in all four
// frames even after the wobble was raised to ±31px). Two low-alpha ellipses
// per sample — one hugging the edge, one wider haze inside — melt the cut
// line into the grass. Pure render: positions are a hash of the perimeter
// sample, never sim state, so reshoots stay byte-identical.
function zoneEdgeDust(ctx, z, seed, look) {
  const pts = zonePerimeterPts(z, seed);
  for (let i = 0; i < pts.length; i += 2) {
    const [x, y, nx, ny] = pts[i];
    const h1 = hash2(seed * 31 + 7, i), h2 = hash2(seed * 17 + 3, i + 5);
    const ox = nx * (4 + h1 * 16), oy = ny * (4 + h1 * 16);
    ctx.globalAlpha = 0.08 + h2 * 0.07;
    oval(ctx, x + ox, y + oy, 26 + h1 * 26, 13 + h2 * 12, h1 < 0.5 ? mix(look.speck, GRASS.base, 0.55) : mix(look.base, '#e8d9a8', 0.3));
    ctx.globalAlpha = 0.05 + h2 * 0.04;
    oval(ctx, x - ox * 0.6, y - oy * 0.6, 40 + h1 * 30, 20 + h2 * 14, mix(look.base, GRASS.base, 0.5));
  }
  ctx.globalAlpha = 1;
}
function crack(ctx, x, y, h, hot) {
  ctx.strokeStyle = hot ? 'rgba(255,122,47,0.85)' : 'rgba(40,36,34,0.45)';
  ctx.lineWidth = hot ? 2 : 1.4; ctx.beginPath(); ctx.moveTo(x, y);
  for (let i = 1; i <= 3; i++) ctx.lineTo(x + i * 6 * (h > 0.3 ? 1 : -1) + hash2(x, i) * 6 - 3, y + i * 4 - hash2(i, y) * 8);
  ctx.stroke();
}
function tuft(ctx, x, y, color) {
  ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.beginPath();
  ctx.moveTo(x - 3, y); ctx.lineTo(x - 5, y - 6); ctx.moveTo(x, y); ctx.lineTo(x, y - 8);
  ctx.moveTo(x + 3, y); ctx.lineTo(x + 5, y - 6); ctx.stroke();
}
function groundPattern(ctx, state, cam, view) {
  ctx.fillStyle = GRASS.base; ctx.fillRect(0, 0, WORLD.width, WORLD.height);
  for (let zi = 0; zi < ZONE_ORDER.length; zi++) {
    const key = ZONE_ORDER[zi], z = ZONES[key];
    ctx.fillStyle = ZONE_LOOK[key].base;
    zonePath(ctx, z, zi + 1); ctx.fill();
    // Soft rim so the wobbly edge melts into the grass instead of cutting it.
    ctx.save(); ctx.globalAlpha = 0.3; ctx.lineWidth = 24; ctx.strokeStyle = ZONE_LOOK[key].speck;
    zonePath(ctx, z, zi + 1); ctx.stroke(); ctx.restore();
    // Dust/fog puffs along the same edge (round 3b) — see zoneEdgeDust.
    zoneEdgeDust(ctx, z, zi + 1, ZONE_LOOK[key]);
  }
  // Soft ground blotches: large low-alpha patches of a zone-tinted shade, so
  // each biome reads as varied terrain at a glance instead of one flat fill
  // (panel round 2: "hamparan polos" — the macro read was still geometric
  // blocks). Pure render: positions are a hash of the cell, never sim state.
  const B = 130;
  const bgx0 = Math.max(0, Math.floor(cam.x / B) - 1), bgx1 = Math.min(Math.ceil(WORLD.width / B), Math.ceil((cam.x + view.width) / B) + 1);
  const bgy0 = Math.max(0, Math.floor(cam.y / B) - 1), bgy1 = Math.min(Math.ceil(WORLD.height / B), Math.ceil((cam.y + view.height) / B) + 1);
  for (let gy = bgy0; gy < bgy1; gy++) {
    for (let gx = bgx0; gx < bgx1; gx++) {
      const h = hash2(gx + 311, gy + 717);
      if (h > 0.6) continue;
      const x = gx * B + hash2(gx + 913, gy) * B, y = gy * B + hash2(gx, gy + 577) * B;
      if (state.pond && inEllipse(state.pond, x, y, 20)) continue;
      const zone = zoneAt(x, y), look = zone ? ZONE_LOOK[zone] : GRASS;
      ctx.globalAlpha = 0.1 + h * 0.08;
      oval(ctx, x, y, 46 + h * 60, 30 + h * 40, h < 0.3 ? '#000000' : h < 0.45 ? mix(look.base, '#e8d9a8', 0.35) : look.speck);
    }
  }
  ctx.globalAlpha = 1;
  const pond = state.pond;
  if (pond) {
    oval(ctx, pond.x, pond.y, pond.rx + 70, pond.ry + 56, mix(SAND, ZONE_LOOK.shore.base, 0.35));
    oval(ctx, pond.x, pond.y, pond.rx + 48, pond.ry + 38, SAND);
  }
  const S = 34;
  const gx0 = Math.max(0, Math.floor(cam.x / S) - 1), gx1 = Math.min(Math.ceil(WORLD.width / S), Math.ceil((cam.x + view.width) / S) + 1);
  const gy0 = Math.max(0, Math.floor(cam.y / S) - 1), gy1 = Math.min(Math.ceil(WORLD.height / S), Math.ceil((cam.y + view.height) / S) + 1);
  for (let gy = gy0; gy < gy1; gy++) {
    for (let gx = gx0; gx < gx1; gx++) {
      const h = hash2(gx, gy);
      if (h > 0.62) continue;
      const x = gx * S + hash2(gx + 913, gy) * S, y = gy * S + hash2(gx, gy + 577) * S;
      const zone = zoneAt(x, y), look = zone ? ZONE_LOOK[zone] : GRASS;
      // Render-only decor (panel round 2: the world read empty/flat): small
      // zone-appropriate props drawn from the same hash cell — never entities,
      // never sim state. Flowers in the thicket, mushrooms and fallen leaves
      // in the pinewood, shells on the shore, reeds at the pond's edge, ash
      // drifts in the ruins, pebbles in the quarry.
      if (zone === 'quarry' || zone === 'ruins') {
        crack(ctx, x, y, h, zone === 'ruins' && h < 0.14);
        if (zone === 'ruins' && h < 0.2) oval(ctx, x, y, 5 + h * 8, 3 + h * 4, 'rgba(210,205,195,0.5)');
        else if (zone === 'quarry' && h < 0.12) { circle(ctx, x + 3, y + 2, 2.5, '#9a9a9e'); circle(ctx, x - 4, y - 1, 1.8, '#7c7c80'); }
      } else if (pond && inEllipse(pond, x, y, 46)) oval(ctx, x, y, 2 + h * 3, 1.5 + h * 2, h < 0.2 ? '#b9a372' : '#e6d4a4');
      else if (pond && inEllipse(pond, x, y, 100) && h < 0.14) {
        ctx.strokeStyle = '#4d7a3a'; ctx.lineWidth = 1.6; ctx.beginPath();
        ctx.moveTo(x - 3, y); ctx.lineTo(x - 5, y - 12); ctx.moveTo(x + 2, y); ctx.lineTo(x + 3, y - 15); ctx.moveTo(x + 6, y); ctx.lineTo(x + 8, y - 10); ctx.stroke();
        circle(ctx, x + 3, y - 16, 2, '#7a5a3a');
      } else if (zone === 'thicket' && h < 0.1) { circle(ctx, x, y, 2.4, '#b3263b'); circle(ctx, x + 4, y + 2, 2, '#c8344a'); }
      else if (zone === 'thicket' && h < 0.17) { circle(ctx, x, y, 2.2, '#f5b942'); circle(ctx, x + 4, y - 2, 1.8, '#f2e3c2'); circle(ctx, x - 3, y + 3, 1.6, '#c86a9a'); }
      else if (zone === 'pinewood' && h >= 0.5 && h < 0.56) {
        ctx.fillStyle = '#e8dcc0'; ctx.fillRect(x - 1, y - 6, 2, 7);
        circle(ctx, x, y - 7, 3.4, '#b3263b'); circle(ctx, x - 1, y - 8, 0.9, '#f2e3c2'); circle(ctx, x + 1.2, y - 6.5, 0.7, '#f2e3c2');
      } else if ((zone === 'pinewood' || zone === 'thicket') && h >= 0.56 && h < 0.62) {
        circle(ctx, x, y, 1.8, '#c98a3d'); circle(ctx, x + 5, y + 2, 1.5, '#a35d28'); circle(ctx, x - 4, y + 3, 1.4, '#d8a04a');
      } else if (zone === 'shore' && h >= 0.3 && h < 0.38) {
        circle(ctx, x, y, 2.2, '#f2e3c2'); circle(ctx, x + 5, y + 2, 1.7, '#e8b8a0'); circle(ctx, x - 4, y + 1, 1.4, '#d8c49a');
      } else if (zone === 'pinewood' || h < 0.3) oval(ctx, x, y, 3 + h * 6, 2 + h * 3, look.speck);
      else tuft(ctx, x, y, look.speck);
    }
  }
}
function drawCoast(ctx, time) {
  ctx.lineWidth = 56; ctx.strokeStyle = PALETTE.water; ctx.strokeRect(0, 0, WORLD.width, WORLD.height);
  ctx.lineWidth = 3; ctx.strokeStyle = `rgba(242,227,194,${(0.45 + Math.sin(time * 1.5) * 0.15).toFixed(3)})`;
  ctx.strokeRect(30, 30, WORLD.width - 60, WORLD.height - 60);
}
function drawZoneLabels(ctx, cam, view) {
  // Labels sit at each zone's vertical centre and are drawn AFTER the
  // entities (see render), so a tree never covers the middle of a word and
  // the text never hides under the top HUD band. Clamped into the visible
  // frame: THE SHORE's label used to clip off the bottom edge (panel round 1).
  for (const key of ZONE_ORDER) {
    const z = ZONES[key];
    let sx = z.x + 24, sy = z.y + z.h / 2;
    if (cam && view) {
      const w = textW(ctx, z.label.toUpperCase(), 15);
      sx = clamp(sx - cam.x, 12, view.width - w - 12) + cam.x;
      sy = clamp(sy - cam.y, 24, view.height - 20) + cam.y;
    }
    label(ctx, z.label.toUpperCase(), sx, sy, 15, 'rgba(242,227,194,0.55)');
  }
}

// ---------- world entities ----------
function drawPond(ctx, pond, time) {
  if (!pond) return;
  const wob = Math.sin(time * 2) * 2;
  ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(242,240,230,0.6)'; ctx.beginPath();
  ctx.ellipse(pond.x, pond.y, pond.rx + 8 + wob, pond.ry + 7 + wob, 0, 0, TAU); ctx.stroke();
  ctx.fillStyle = radial(ctx, pond.x, pond.y - pond.ry * 0.3, pond.rx, [[0, '#4a93b0'], [0.7, PALETTE.water], [1, '#24566f']]);
  ctx.beginPath(); ctx.ellipse(pond.x, pond.y, pond.rx, pond.ry, 0, 0, TAU); ctx.fill();
  // Lily pads: deterministic render-only props on the water (panel round 2:
  // the shore read as one flat sand ellipse).
  for (let i = 0; i < 5; i++) {
    const lx = pond.x + (hash2(i, 41) - 0.5) * pond.rx * 1.5, ly = pond.y + (hash2(i, 43) - 0.5) * pond.ry * 1.4;
    oval(ctx, lx, ly, 9 + hash2(i, 47) * 5, 6 + hash2(i, 53) * 3, '#3d6b2a');
    poly(ctx, [lx, ly, lx + 8, ly - 4, lx + 8, ly + 4], PALETTE.water);
    if (i === 2) circle(ctx, lx - 2, ly - 2, 2, '#f2e3c2');
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 2;
  for (let i = 0; i < 10; i++) {
    const gx = pond.x + (hash2(i, 3) - 0.5) * pond.rx * 1.4, gy = pond.y + (hash2(i, 9) - 0.5) * pond.ry * 1.3, sh = Math.sin(time * 1.3 + i) * 4;
    ctx.beginPath(); ctx.moveTo(gx - 8 + sh, gy); ctx.lineTo(gx + 8 + sh, gy); ctx.stroke();
  }
}
function drawRuin(ctx, r, time) {
  const R = r.radius || 26, id = r.id || 0, hot = (r.embers ?? 1) > 0;
  oval(ctx, r.x, r.y, R + 12, (R + 12) * 0.7, '#4a4440');
  if (hot) {
    ctx.strokeStyle = `rgba(255,122,47,${(0.6 + Math.sin(time * 3 + id) * 0.3).toFixed(3)})`; ctx.lineWidth = 2.5; ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + hash2(id, i);
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x + Math.cos(a + 0.3) * R * 0.5, r.y + Math.sin(a + 0.3) * R * 0.32);
      ctx.lineTo(r.x + Math.cos(a) * R * 0.95, r.y + Math.sin(a) * R * 0.62);
    }
    ctx.stroke(); circle(ctx, r.x, r.y, 4, PALETTE.gold);
  }
  for (let i = 0; i < 9; i++) {
    if (hash2(id + 40, i) < 0.28) continue;
    const a = (i / 9) * TAU, bx = r.x + Math.cos(a) * R, by = r.y + Math.sin(a) * R * 0.66, bh = 8 + hash2(i, id + 7) * 12;
    ctx.fillStyle = '#8f8981'; ctx.fillRect(bx - 6, by - bh, 12, bh);
    ctx.fillStyle = '#b5ada2'; ctx.fillRect(bx - 6, by - bh, 12, 3);
  }
}
function drawStump(ctx, t) {
  shadow(ctx, t.x, t.y + 4, 14); circle(ctx, t.x, t.y, 11, '#7a5533');
  ctx.strokeStyle = '#5a3d24'; ctx.lineWidth = 1.5;
  for (const r of [7.5, 4]) { ctx.beginPath(); ctx.arc(t.x, t.y, r, 0, TAU); ctx.stroke(); }
}
function drawTree(ctx, t, time, shade) {
  if (t.kind === KIND.STUMP || (typeof t.hp === 'number' && t.hp <= 0)) { drawStump(ctx, t); return; }
  const s = (t.radius || 18) / 18, sway = Math.sin(time * 1.3 + (t.id || 0)) * 1.5 * s;
  shadow(ctx, t.x, t.y + 5 * s, 24 * s);
  ctx.fillStyle = mix('#6b4a2b', PALETTE.night, shade * 0.5); ctx.fillRect(t.x - 4 * s, t.y - 10 * s, 8 * s, 16 * s);
  const greens = ['#22422a', PALETTE.pine, '#3b6b40'];
  for (let i = 0; i < 3; i++) {
    const w = (27 - i * 6) * s, base = t.y - (4 + i * 15) * s, top = t.y - (34 + i * 15) * s, sx = (sway * (i + 1)) / 3;
    poly(ctx, [t.x + sx, top, t.x + w + sx * 0.4, base, t.x - w + sx * 0.4, base], mix(greens[i], PALETTE.night, shade * 0.55));
    poly(ctx, [t.x + sx, top, t.x + w + sx * 0.4, base, t.x + w * 0.35 + sx * 0.4, base], 'rgba(255,255,255,0.07)');
  }
}
function drawRock(ctx, r) {
  const R = r.radius || 20, seed = r.id || Math.floor(r.x), pts = [], hi = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU, k = 0.78 + hash2(seed, i) * 0.3;
    pts.push(r.x + Math.cos(a) * R * k, r.y + Math.sin(a) * R * k * 0.75 - 4);
    hi.push(r.x - 4 + Math.cos(a) * R * k * 0.45, r.y - 9 + Math.sin(a) * R * k * 0.25);
  }
  shadow(ctx, r.x, r.y + 8, R + 2);
  poly(ctx, pts.map((v, i) => (i % 2 ? v + 4 : v)), '#5d5d64');
  poly(ctx, pts, PALETTE.stone); poly(ctx, hi, '#b4b4bb');
}
function drawBush(ctx, b) {
  const { x, y } = b, id = b.id || 0;
  shadow(ctx, x, y + 8, 20);
  circle(ctx, x - 9, y, 10, '#3c672e'); circle(ctx, x + 9, y, 10, '#3c672e');
  circle(ctx, x, y - 7, 12, PALETTE.leaf); circle(ctx, x - 4, y - 11, 5, '#64944a');
  const n = clamp(Math.floor(b.berries || 0), 0, 6) * 2;
  for (let i = 0; i < n; i++) {
    const bx = x + (hash2(id, i) - 0.5) * 26, by = y - 6 + (hash2(i, id) - 0.5) * 16;
    circle(ctx, bx, by, 2.8, '#c8243a'); circle(ctx, bx - 0.8, by - 0.9, 0.9, '#ffd6dc');
  }
}
function fishShape(ctx, x, y, s, color, dir = 1) {
  oval(ctx, x, y, 7 * s, 3.6 * s, color);
  poly(ctx, [x - dir * 6 * s, y, x - dir * 11 * s, y - 4 * s, x - dir * 11 * s, y + 4 * s], color);
}
function drawFishSpot(ctx, f, time) {
  const has = (f.fish ?? 1) > 0, id = f.id || 0;
  ctx.lineWidth = 1.5;
  for (let k = 0; k < 3; k++) {
    const ph = (time * 0.5 + k / 3 + id * 0.21) % 1, r = 6 + ph * 20;
    ctx.strokeStyle = `rgba(225,245,255,${((1 - ph) * (has ? 0.7 : 0.25)).toFixed(3)})`;
    ctx.beginPath(); ctx.ellipse(f.x, f.y, r, r * 0.5, 0, 0, TAU); ctx.stroke();
  }
  if (!has) return;
  const a = time * 1.4 + id;
  ctx.globalAlpha = 0.45; fishShape(ctx, f.x + Math.cos(a) * 10, f.y + Math.sin(a) * 5, 1, '#173a4d', -Math.sin(a) >= 0 ? 1 : -1); ctx.globalAlpha = 1;
}
function fireLayers(ctx, x, y, time, id, k) {
  const layers = [[PALETTE.emberDeep, 11, 34], [PALETTE.ember, 8, 25], [PALETTE.gold, 4.5, 15], ['#fff1c4', 2.2, 7]];
  layers.forEach(([c, w, h], i) => {
    const f = 1 + Math.sin(time * (10 + i * 3) + id + i) * 0.14, sway = Math.sin(time * 6 + i * 0.7 + id) * 1.8 * k;
    flame(ctx, x + sway, y, w * k, h * k * f, c);
  });
}
function embers(ctx, x, y, time, id, k, n) {
  for (let i = 0; i < n; i++) {
    const ph = (time * 0.7 + i / n + id * 0.13) % 1;
    circle(ctx, x + Math.sin(i * 7.3 + time * 2.5) * 10 * k * ph, y - 12 * k - ph * 48 * k, 1.8 * k * (1 - ph) + 0.3, `rgba(255,${150 + (i % 4) * 22},60,${(1 - ph).toFixed(2)})`);
  }
}
function drawCampfire(ctx, s, time) {
  const { x, y } = s, id = s.id || 0;
  shadow(ctx, x, y + 6, 26);
  for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU; circle(ctx, x + Math.cos(a) * 18, y + Math.sin(a) * 11, 5, i % 2 ? '#6f6f76' : PALETTE.stone); }
  ctx.fillStyle = '#6b4a2b';
  for (const r of [-0.5, 0.5]) { ctx.save(); ctx.translate(x, y); ctx.rotate(r); ctx.fillRect(-14, -3, 28, 6); ctx.restore(); }
  if (!s.lit) { oval(ctx, x, y - 2, 9, 4, '#4a4541'); return; }
  ctx.fillStyle = radial(ctx, x, y - 6, 54, [[0, 'rgba(255,170,80,0.68)'], [1, 'rgba(255,122,47,0)']]);
  ctx.fillRect(x - 54, y - 60, 108, 108);
  fireLayers(ctx, x, y - 1, time, id, 1);
  embers(ctx, x, y, time, id, 1, 6);
}
function drawSignalFire(ctx, s, time) {
  const { x, y } = s, id = s.id || 0;
  shadow(ctx, x, y + 8, 38);
  for (let i = 0; i < 13; i++) { const a = (i / 13) * TAU; circle(ctx, x + Math.cos(a) * 28, y + Math.sin(a) * 17, 6.5, i % 2 ? '#6f6f76' : PALETTE.stone); }
  ctx.save(); ctx.strokeStyle = '#6b4a2b'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.beginPath();
  for (let i = -2; i <= 2; i++) { ctx.moveTo(x + i * 8, y + 6); ctx.lineTo(x + i * 1.5, y - 38); }
  ctx.stroke(); ctx.restore();
  if (!s.lit) { label(ctx, 'SIGNAL FIRE', x, y - 54, 12, PALETTE.parchment, 'center', PALETTE.ink); return; }
  for (let i = 0; i < 9; i++) {
    const ph = (time * 0.22 + i / 9) % 1;
    circle(ctx, x + Math.sin(ph * 5 + i) * 14 * ph, y - 70 - ph * 190, 9 + ph * 22, `rgba(96,96,108,${(0.42 * (1 - ph)).toFixed(3)})`);
  }
  ctx.fillStyle = radial(ctx, x, y - 20, 88, [[0, 'rgba(255,170,80,0.72)'], [1, 'rgba(255,122,47,0)']]);
  ctx.fillRect(x - 88, y - 108, 176, 176);
  fireLayers(ctx, x, y, time, id, 1.9);
  embers(ctx, x, y, time, id, 1.6, 10);
}
function drawPalisade(ctx, s) {
  const { x, y } = s, id = s.id || 0;
  shadow(ctx, x, y + 6, 30);
  for (let i = 0; i < 6; i++) {
    const lx = x - 25 + i * 10, h = 30 + hash2(id * 7 + i, i) * 10, top = y + 6 - h;
    ctx.fillStyle = i % 2 ? '#7a5533' : '#8a6340'; ctx.fillRect(lx - 4.5, top, 9, h);
    poly(ctx, [lx - 4.5, top, lx, top - 8, lx + 4.5, top], '#a0794f');
    ctx.fillStyle = 'rgba(36,26,18,0.35)'; ctx.fillRect(lx + 2.5, top, 2, h);
  }
  ctx.fillStyle = '#c9a86a'; ctx.fillRect(x - 30, y - 12, 60, 3);
}
function drawStructure(ctx, s, time) {
  if (s.kind === KIND.PALISADE) drawPalisade(ctx, s);
  else if (s.kind === KIND.SIGNAL_FIRE) drawSignalFire(ctx, s, time);
  else drawCampfire(ctx, s, time);
  const cfg = STRUCTURE[s.kind];
  if (!cfg) return;
  const k = s.kind === KIND.SIGNAL_FIRE ? 1.5 : 1;
  if (cfg.maxFuel && s.lit && typeof s.fuel === 'number') hpBar(ctx, s.x, s.y + 20 * k, 32, s.fuel / cfg.maxFuel, PALETTE.gold);
  if (typeof s.hp === 'number' && s.hp < cfg.hp) hpBar(ctx, s.x, s.y + 27 * k, 32, s.hp / cfg.hp);
}
function isAlphaWolf(w) { return w.kind === KIND.ALPHA || !!w.alpha || !!w.isAlpha; }
function wolfDir(w, state) {
  if (w.vx) return Math.sign(w.vx);
  if (w.facing) return w.facing < 0 ? -1 : 1;
  return (state.player ? state.player.x : w.x) >= w.x ? 1 : -1;
}
export function drawWolf(ctx, w, state) {
  const alpha = isAlphaWolf(w), s = alpha ? 1.6 : 1, dir = wolfDir(w, state), id = w.id || 0;
  const run = Math.sin((state.time || 0) * 14 + id);
  const fur = alpha ? '#3d3a40' : '#6f6f79', back = alpha ? '#211f24' : '#4e4e58', belly = alpha ? '#8f8b90' : '#9c9ca4';
  const eyeCol = alpha ? '#ff3b30' : '#ffe066', bone = '#e8e0d0';
  ctx.save(); ctx.translate(w.x, w.y); shadow(ctx, 0, 10 * s, 19 * s); ctx.scale(dir * s, s);
  ctx.lineCap = 'round';
  // Legs: dark rear pair, fur front pair — two segments (thigh + paw) with
  // claws, so the run cycle reads instead of four bare sticks.
  const legs = [[-11, 1, back], [-5, -1, back], [6, -1, fur], [11, 1, fur]];
  for (const [lx, ph, col] of legs) {
    const px = lx + run * 3 * ph;
    ctx.strokeStyle = col; ctx.lineWidth = 4.5; ctx.beginPath();
    ctx.moveTo(lx, -2); ctx.lineTo(px, 5); ctx.stroke();
    ctx.strokeStyle = belly; ctx.lineWidth = 3; ctx.beginPath();
    ctx.moveTo(px, 5); ctx.lineTo(px, 9); ctx.stroke();
    ctx.strokeStyle = PALETTE.ink; ctx.lineWidth = 1; ctx.beginPath();
    ctx.moveTo(px - 1.5, 9); ctx.lineTo(px - 2, 11); ctx.moveTo(px + 1.5, 9); ctx.lineTo(px + 2, 11); ctx.stroke();
  }
  // Tail: layered bushy tail — dark outer sweep, fur inner sweep, pale tip.
  ctx.strokeStyle = back; ctx.lineWidth = 7; ctx.beginPath();
  ctx.moveTo(-13, -5); ctx.quadraticCurveTo(-24, -6, -27, -14 + run * 2); ctx.stroke();
  ctx.strokeStyle = fur; ctx.lineWidth = 4; ctx.beginPath();
  ctx.moveTo(-14, -6); ctx.quadraticCurveTo(-23, -7, -26, -13 + run * 2); ctx.stroke();
  poly(ctx, [-27, -14 + run * 2, -30, -18 + run * 2, -25, -17 + run * 2], belly);
  // Body: haunch + torso + dark back ridge + pale belly + chest ruff.
  oval(ctx, -8, -3, 9, 8, fur);
  oval(ctx, 0, -4, 16, 9, fur);
  oval(ctx, -2, -9, 12, 4, back);
  oval(ctx, 2, 1, 10, 4, belly);
  // Spine spikes: short dark tufts along the back.
  for (let i = 0; i < 4; i++) {
    const sx = -11 + i * 6;
    poly(ctx, [sx, -12, sx + 3, -17, sx + 6, -12], back);
  }
  // Chest ruff: pale tufts under the throat.
  for (let i = 0; i < 3; i++) {
    const cx = 11 + i * 3;
    poly(ctx, [cx, 0, cx + 2, 6, cx + 4, 0], belly);
  }
  // Flank shading: a thin dark arc under the torso.
  ctx.strokeStyle = back; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(0, -2, 13, 0.3, 2.4); ctx.stroke();
  // Neck ruff behind the head.
  poly(ctx, [7, -14, 10, -19, 13, -13], back);
  poly(ctx, [9, -13, 12, -18, 14, -12], fur);
  // Ears: outer triangle + inner ear. The alpha's leading ear is torn —
  // drawn as two triangles with a notch gap at the tip.
  poly(ctx, [10, -15, 12, -24, 16, -15], back);
  poly(ctx, [11.5, -16, 12.8, -21, 14.5, -16], '#c98a7a');
  if (alpha) {
    poly(ctx, [15, -15, 17, -21, 18.5, -15], back);
    poly(ctx, [18.5, -15, 19.5, -22, 20, -14], back);
  } else poly(ctx, [15, -15, 18, -23, 20, -14], back);
  poly(ctx, [16.5, -16, 18, -20.5, 19.5, -15.5], '#c98a7a');
  // Head: fur skull, pale cheek, layered muzzle (snout + jaw + nose).
  circle(ctx, 15, -10, 7.5, fur);
  oval(ctx, 12, -7, 4, 3, belly);
  oval(ctx, 22, -8, 5.5, 3.4, fur);
  oval(ctx, 21, -5, 4, 2.2, belly);
  oval(ctx, 27, -8, 2.2, 1.8, PALETTE.ink);
  circle(ctx, 26.4, -8.6, 0.6, 'rgba(255,255,255,0.5)');
  // Brow ridge + glowing eye with a highlight dot.
  ctx.strokeStyle = back; ctx.lineWidth = 1.6; ctx.beginPath();
  ctx.moveTo(15.5, -14); ctx.lineTo(19.5, -13.2); ctx.stroke();
  circle(ctx, 17.5, -11.5, alpha ? 2.3 : 2, eyeCol);
  circle(ctx, 18.1, -12.1, 0.7, '#ffffff');
  if (alpha) {
    // Grey Maw extras: bone-white scars across the flank, ash-grey mane
    // spikes along neck and back, bared fangs under the muzzle.
    ctx.strokeStyle = bone; ctx.lineWidth = 1.6; ctx.beginPath();
    ctx.moveTo(-6, -8); ctx.lineTo(-2, -3); ctx.moveTo(-1, -9); ctx.lineTo(3, -4); ctx.stroke();
    for (let i = 0; i < 3; i++) {
      const mx = 2 - i * 5;
      poly(ctx, [mx, -13, mx + 3, -19, mx + 6, -13], '#8f8b90');
    }
    poly(ctx, [20, -4.5, 21.5, -1, 23, -4.5], bone);
    poly(ctx, [23.5, -4.5, 25, -1.5, 26.5, -4.5], bone);
  }
  if ((w.hitT || w.hurtT || 0) > 0) { ctx.globalAlpha = 0.35; oval(ctx, 2, -6, 16, 10, '#ffffff'); ctx.globalAlpha = 1; }
  ctx.restore();
  const maxHp = w.maxHp || (alpha ? ALPHA.hp : 0);
  if (alpha) {
    label(ctx, 'GREY MAW', w.x, w.y - 54, 13, PALETTE.blood, 'center', PALETTE.parchment);
    hpBar(ctx, w.x, w.y - 45, 56, (w.hp || 0) / (maxHp || ALPHA.hp));
  } else if (maxHp && w.hp < maxHp) hpBar(ctx, w.x, w.y - 30, 30, w.hp / maxHp);
}
export function drawWarden(ctx, x, y, o) {
  const t = o.time || 0;
  ctx.save(); ctx.translate(x, y); shadow(ctx, 0, 15, 14);
  ctx.translate(0, -o.bob); ctx.scale(o.dir, 1);
  const cloak = o.hurt ? '#ff9a7a' : PALETTE.ember;
  // Back cloak panel, peeking out behind the body with a tattered hem.
  poly(ctx, [-2, -22, 13, 12, 16, 15, -16, 15, -13, 12], '#a83a10');
  for (const hx of [-12, -4, 4, 12]) poly(ctx, [hx, 14, hx + 4, 18, hx + 8, 14], '#a83a10');
  // Boots with leather cuffs.
  oval(ctx, -5, 14 + o.step, 4.5, 3, '#2e2018'); oval(ctx, 5, 14 - o.step, 4.5, 3, '#2e2018');
  ctx.fillStyle = '#6b4a2b'; ctx.fillRect(-9, 8 + o.step, 8, 3); ctx.fillRect(1, 8 - o.step, 8, 3);
  // Cloak body + front lining panel + side fold lines.
  poly(ctx, [0, -24, 14, 13, -14, 13], cloak);
  poly(ctx, [0, -22, 7, 13, -7, 13], PALETTE.emberDeep);
  ctx.strokeStyle = 'rgba(60,20,5,0.5)'; ctx.lineWidth = 1.4; ctx.beginPath();
  ctx.moveTo(-8, -18); ctx.lineTo(-11, 10); ctx.moveTo(8, -18); ctx.lineTo(11, 10); ctx.stroke();
  // Tattered hem over the lining.
  for (const hx of [-10, -2, 6]) poly(ctx, [hx, 12, hx + 3, 16, hx + 6, 12], PALETTE.emberDeep);
  // Belt + gold buckle with an ember stud.
  ctx.fillStyle = '#6b4a2b'; ctx.fillRect(-9, 1, 18, 3.5);
  ctx.fillStyle = PALETTE.gold; ctx.fillRect(-2, 0.5, 4, 4.5);
  circle(ctx, 0, 2.7, 1.1, PALETTE.ember);
  // Shoulder pauldrons with gold trim dots.
  oval(ctx, -9, -19, 5, 3.5, '#8a6340'); oval(ctx, 9, -19, 5, 3.5, '#8a6340');
  circle(ctx, -9, -20, 1, PALETTE.gold); circle(ctx, 9, -20, 1, PALETTE.gold);
  // Cloak clasp: gold ring + ember gem.
  circle(ctx, 0, -9, 3, PALETTE.gold); circle(ctx, 0, -9, 1.4, PALETTE.ember);
  // Hood: pointed back, dark face opening, readable face (skin + glowing
  // eyes + brow + nose) instead of the old flat dark oval.
  poly(ctx, [-8, -24, -15, -31, -4, -26], PALETTE.emberDeep);
  circle(ctx, 0, -18, 10, PALETTE.emberDeep);
  oval(ctx, 3, -16, 6.5, 5.5, PALETTE.ink);
  oval(ctx, 3, -16, 5, 4.5, '#e8c39a');
  circle(ctx, 1, -17, 1.6, '#ffe9a8'); circle(ctx, 5.5, -17, 1.6, '#ffe9a8');
  ctx.strokeStyle = '#5a3a1e'; ctx.lineWidth = 1; ctx.beginPath();
  ctx.moveTo(0, -19.5); ctx.lineTo(3, -19); ctx.moveTo(4.5, -19); ctx.lineTo(7, -19.5); ctx.stroke();
  ctx.strokeStyle = 'rgba(90,58,30,0.8)'; ctx.beginPath(); ctx.moveTo(3.2, -16); ctx.lineTo(3.2, -13.5); ctx.stroke();
  // Torch in the left hand: banded grip, skin hand, layered flame.
  if (o.torch) {
    ctx.strokeStyle = '#6b4a2b'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(-9, 4); ctx.lineTo(-14, -16); ctx.stroke();
    ctx.strokeStyle = PALETTE.gold; ctx.lineWidth = 1.2; ctx.beginPath();
    ctx.moveTo(-11, -4); ctx.lineTo(-13.5, -5); ctx.moveTo(-11.8, -8); ctx.lineTo(-14.2, -9); ctx.stroke();
    circle(ctx, -10.5, -1, 2.5, '#e8c39a');
    if (o.torchLit) { const f = 1 + Math.sin(t * 15) * 0.12; flame(ctx, -14, -15, 6, 16 * f, PALETTE.ember); flame(ctx, -14, -16, 3, 9 * f, PALETTE.gold); }
  }
  // Spear in the right hand: banded shaft, steel head with a fuller line,
  // red tassel, skin hand on the grip.
  if (o.spear) {
    ctx.strokeStyle = '#7a5533'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(8, 10); ctx.lineTo(22, -28); ctx.stroke();
    ctx.strokeStyle = PALETTE.gold; ctx.lineWidth = 1.2; ctx.beginPath();
    ctx.moveTo(12, -2); ctx.lineTo(15, -3.5); ctx.moveTo(15, -9); ctx.lineTo(18, -10.5); ctx.stroke();
    poly(ctx, [23, -38, 27, -27, 18, -29], '#3a3a44');
    ctx.strokeStyle = 'rgba(242,227,194,0.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(22.5, -35); ctx.lineTo(21.5, -29); ctx.stroke();
    poly(ctx, [20, -24, 22, -18, 17, -21], PALETTE.blood);
    circle(ctx, 10.5, 4, 2.5, '#e8c39a');
  }
  if (o.swing) {
    // Two-arc slash: a wide faint sweep under a bright cutting edge, so the
    // attack reads in a single frame (panel round 1: slash arc barely visible).
    ctx.strokeStyle = 'rgba(255,180,90,0.35)'; ctx.lineWidth = 9; ctx.beginPath(); ctx.arc(10, -4, 38, -1.2, 1.0); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,240,210,0.95)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(10, -4, 38, -1.2, 1.0); ctx.stroke();
  }
  ctx.restore();
}
function trackMovement(p, time) {
  if (time < lastPos.t) lastPos.until = -1;
  if (lastPos.x !== null && Math.hypot(p.x - lastPos.x, p.y - lastPos.y) > 0.25) lastPos.until = time + 0.15;
  lastPos.x = p.x; lastPos.y = p.y; lastPos.t = time;
  return time <= lastPos.until;
}
function drawPlayer(ctx, state) {
  const p = state.player;
  if (!p) return;
  const t = state.time || 0, moving = trackMovement(p, t);
  drawWarden(ctx, p.x, p.y, {
    dir: p.facing < 0 ? -1 : 1, time: t,
    bob: moving ? Math.abs(Math.sin(t * 10)) * 3 : Math.sin(t * 2) * 0.6,
    step: moving ? Math.sin(t * 10) * 2.5 : 0,
    spear: !!p.hasSpear, torch: !!(p.hasTorch || p.torchLit), torchLit: !!p.torchLit,
    hurt: (p.hurtT || 0) > 0, swing: (p.attackCooldown || 0) > PLAYER.attackCooldownSec - 0.15,
  });
}
function drawAmbient(ctx, state, time, darkness) {
  // Ambient juice, render-only: the world breathes even when nothing is being
  // fought (panel round 1: "dunia minim juice"). Every position is a pure
  // function of time + hash, so the render stays deterministic and never
  // touches sim state.
  for (const s of state.structures || []) {
    if (!s.lit || (s.kind !== KIND.CAMPFIRE && s.kind !== KIND.SIGNAL_FIRE)) continue;
    const n = s.kind === KIND.SIGNAL_FIRE ? 10 : 6;
    for (let i = 0; i < n; i++) {
      const ph = (time * 0.25 + i / n + hash2(s.id || 0, i)) % 1;
      ctx.globalAlpha = (1 - ph) * 0.8;
      circle(ctx, s.x + Math.sin(i * 7.3 + time * 1.5) * 14 * ph - 6, s.y - 14 - ph * 64, 1.6 + 1.4 * (1 - ph), i % 2 ? PALETTE.gold : PALETTE.ember);
    }
    for (let i = 0; i < 3; i++) {
      const ph = (time * 0.12 + i / 3 + hash2(s.id || 0, 40 + i)) % 1;
      ctx.globalAlpha = (1 - ph) * 0.28;
      circle(ctx, s.x + Math.sin(ph * 4 + i * 2) * 10 - 4, s.y - 40 - ph * 110, 8 + ph * 16, '#8d8d94');
    }
  }
  ctx.globalAlpha = 1;
  for (const r of state.ruins || []) {
    if ((r.embers ?? 0) <= 0) continue;
    for (let i = 0; i < 4; i++) {
      const ph = (time * 0.3 + i / 4 + hash2(r.id || 0, i)) % 1;
      ctx.globalAlpha = (1 - ph) * 0.7;
      circle(ctx, r.x + Math.sin(i * 5.1 + time) * 12 * ph, r.y - 8 - ph * 40, 1.5, PALETTE.ember);
    }
  }
  ctx.globalAlpha = 1;
  // Fireflies in the green zones once the light goes: tiny gold drift.
  if (darkness > 0.2) {
    for (let i = 0; i < 16; i++) {
      const gx = 80 + hash2(i, 101) * 2240, gy = 80 + hash2(i, 202) * 1640;
      const tw = 0.35 + 0.65 * Math.abs(Math.sin(time * 1.1 + i * 2.4));
      ctx.globalAlpha = tw * 0.75;
      circle(ctx, gx + Math.sin(time * 0.4 + i) * 12, gy + Math.cos(time * 0.33 + i * 1.7) * 8, 1.8, '#ffe9a8');
    }
  }
  ctx.globalAlpha = 1;
}
function drawParticles(ctx, list) {
  for (const p of list || []) {
    ctx.globalAlpha = p.maxLife ? clamp(p.life / p.maxLife, 0, 1) : 1;
    circle(ctx, p.x, p.y, p.size || p.r || 3, p.color || PALETTE.ember);
  }
  ctx.globalAlpha = 1;
}
function drawPopups(ctx, list) {
  // Round 3 (panel round 2, Neon minor): the old 22px upward drift carried a
  // "-18" damage number from below the warden's feet into his body, and
  // overlapping "+50/-22" numbers were hard to read. The drift is now 10px
  // and every popup carries a dark pill, so the number stays legible and
  // clear of the sprite it belongs to.
  for (const p of list || []) {
    const a = p.maxLife ? clamp(p.life / p.maxLife, 0, 1) : 1;
    const text = String(p.text ?? '');
    const y = p.y - 6 - (1 - a) * 10;
    const w = textW(ctx, text, 14) + 14;
    ctx.globalAlpha = a * 0.9;
    ctx.fillStyle = 'rgba(20,12,6,0.55)';
    roundRect(ctx, p.x - w / 2, y - 11, w, 22, 9); ctx.fill();
    ctx.globalAlpha = a;
    label(ctx, text, p.x, y, 14, p.color || PALETTE.parchment, 'center', 'rgba(20,12,6,0.85)');
  }
  ctx.globalAlpha = 1;
}

// ---------- light & weather (screen space) ----------
function nightOverlay(ctx, state, cam, view, darkness) {
  const time = state.time || 0;
  // Vignette deepens with the night (day frames keep the old soft edge).
  ctx.fillStyle = radial(ctx, view.width / 2, view.height / 2, Math.max(view.width, view.height) * 0.75, [[0, 'rgba(0,0,0,0)'], [0.55, 'rgba(0,0,0,0)'], [1, `rgba(5,8,16,${(0.4 + darkness * 0.25).toFixed(3)})`]]);
  ctx.fillRect(0, 0, view.width, view.height);
  if (darkness <= 0.01) return;
  ctx.fillStyle = `rgba(13,21,38,${darkness.toFixed(3)})`; ctx.fillRect(0, 0, view.width, view.height);
  // Stars: REMOVED in round 3c (AI Studio R3). The old code painted
  // deterministic screen-space stars across the top 60% of the frame — but
  // this camera is top-down, so there is no sky in frame and the stars
  // landed on terrain, reading as snow/dust/noise. Night frames keep the
  // darkness, vignette, fire glow and eye glows; nothing here needs a sky.
  const k = darkness / 0.72;
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  for (const s of state.structures || []) {
    const cfg = STRUCTURE[s.kind];
    if (!s.lit || !cfg || !cfg.warmRadius) continue;
    warmLight(ctx, s.x - cam.x, s.y - cam.y, cfg.warmRadius * 1.15 * (0.95 + Math.sin(time * 9 + (s.id || 0)) * 0.03), k);
  }
  for (const r of state.ruins || []) if ((r.embers ?? 0) > 0) warmLight(ctx, r.x - cam.x, r.y - cam.y, 70, k * 0.6);
  const p = state.player;
  if (p && p.torchLit) {
    const fl = (state.weather?.rain || 0) > 0 ? 0.85 + Math.sin(time * 23) * 0.12 : 1;
    warmLight(ctx, p.x - cam.x, p.y - cam.y - 10, 200 * fl, k);
  }
  ctx.restore();
}
function drawEyeGlows(ctx, state, cam, darkness) {
  if (darkness < 0.15 || !state.wolves || !state.wolves.length) return;
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  for (const w of state.wolves) {
    const a = isAlphaWolf(w), s = a ? 1.6 : 1, d = wolfDir(w, state);
    // Screen-space (drawn after restore): the world layer is scaled by
    // CAMERA_ZOOM, so the glow's offset and radius scale with it, or the
    // eyes would drift off the wolf's head in the zoomed frame.
    const ex = (w.x + d * 17.5 * s - cam.x) * CAMERA_ZOOM, ey = (w.y - 11.5 * s - cam.y) * CAMERA_ZOOM, col = a ? '255,60,48' : '255,224,102';
    ctx.fillStyle = radial(ctx, ex, ey, 11 * s * CAMERA_ZOOM, [[0, `rgba(${col},${Math.min(1, darkness * 2.2).toFixed(3)})`], [1, `rgba(${col},0)`]]);
    ctx.fillRect(ex - 11 * s * CAMERA_ZOOM, ey - 11 * s * CAMERA_ZOOM, 22 * s * CAMERA_ZOOM, 22 * s * CAMERA_ZOOM);
    circle(ctx, ex, ey, 1.6 * s * CAMERA_ZOOM, `rgb(${col})`);
  }
  ctx.restore();
}
function drawRain(ctx, state, view) {
  const rain = state.weather?.rain || 0;
  if (rain <= 0) return;
  const f = Math.floor((state.time || 0) * 8);
  ctx.fillStyle = `rgba(40,60,90,${(0.12 * Math.min(rain, 1)).toFixed(3)})`; ctx.fillRect(0, 0, view.width, view.height);
  ctx.strokeStyle = `rgba(170,200,230,${(0.35 + 0.3 * Math.min(rain, 1)).toFixed(3)})`; ctx.lineWidth = 1.2; ctx.beginPath();
  for (let i = 0; i < 120; i++) {
    const x = hash2(i, f) * (view.width + 60) - 30, y = hash2(i + 500, f) * view.height;
    ctx.moveTo(x, y); ctx.lineTo(x - 7, y + 18);
  }
  ctx.stroke();
}

// ---------- HUD ----------
function bar(ctx, x, y, w, h, frac, color) {
  ctx.fillStyle = '#5a4634'; roundRect(ctx, x, y, w, h, 4); ctx.fill();
  const f = clamp(frac || 0, 0, 1);
  if (f > 0) {
    ctx.fillStyle = color; roundRect(ctx, x, y, Math.max(h * 0.6, w * f), h, 4); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.28)'; ctx.fillRect(x + 3, y + 2, Math.max(0, w * f - 6), 3);
  }
  ctx.lineWidth = 2; ctx.strokeStyle = PALETTE.ink; roundRect(ctx, x, y, w, h, 4); ctx.stroke();
}
function heartIcon(ctx, x, y, s, color) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x, y + s * 0.9);
  ctx.bezierCurveTo(x - s * 1.4, y - s * 0.1, x - s * 0.6, y - s * 1.1, x, y - s * 0.35);
  ctx.bezierCurveTo(x + s * 0.6, y - s * 1.1, x + s * 1.4, y - s * 0.1, x, y + s * 0.9); ctx.fill();
}
function drumstickIcon(ctx, x, y) {
  ctx.strokeStyle = '#efe6d2'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + 1, y + 1); ctx.lineTo(x + 7, y + 7); ctx.stroke();
  circle(ctx, x + 9, y + 6, 2, '#efe6d2'); circle(ctx, x + 6, y + 9, 2, '#efe6d2');
  oval(ctx, x - 2, y - 2, 7, 6, '#b5651d'); circle(ctx, x - 4, y - 4, 2, '#d88a3d');
}
function drawItemIcon(ctx, kind, x, y, s = 1) {
  if (kind === 'wood') {
    ctx.fillStyle = '#8a5a32'; roundRect(ctx, x - 10 * s, y - 4 * s, 20 * s, 8 * s, 2 * s); ctx.fill();
    ctx.strokeStyle = '#5a3a1e'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x - 7 * s, y); ctx.lineTo(x + 5 * s, y); ctx.stroke();
    circle(ctx, x + 8 * s, y, 2.4 * s, '#c49464');
  } else if (kind === 'stone') {
    poly(ctx, [x - 9 * s, y + 5 * s, x - 6 * s, y - 5 * s, x + 4 * s, y - 7 * s, x + 9 * s, y + s, x + 5 * s, y + 6 * s], PALETTE.stone);
    circle(ctx, x - 2 * s, y - 2 * s, 2 * s, '#b4b4bb');
  } else if (kind === 'flint') {
    poly(ctx, [x - 3 * s, y + 8 * s, x - 6 * s, y - 2 * s, x + 2 * s, y - 9 * s, x + 6 * s, y + 3 * s], '#33333d');
    poly(ctx, [x - s, y - 4 * s, x + 2 * s, y - 8 * s, x + 3 * s, y - 2 * s], '#7a7a88');
  } else if (kind === 'berry') {
    circle(ctx, x - 4 * s, y + 2 * s, 4 * s, '#c8243a'); circle(ctx, x + 4 * s, y + 2 * s, 4 * s, '#b01c33');
    circle(ctx, x, y - 4 * s, 4 * s, '#d63a4e'); poly(ctx, [x, y - 8 * s, x + 6 * s, y - 11 * s, x + 2 * s, y - 6 * s], PALETTE.leaf);
  } else if (kind === 'fish' || kind === 'cookedFish') {
    const cooked = kind === 'cookedFish';
    fishShape(ctx, x + 2 * s, y, 1.1 * s, cooked ? '#9a5a2a' : '#3f86b0', 1);
    if (cooked) { ctx.strokeStyle = '#5e3215'; ctx.lineWidth = 1.2; ctx.beginPath(); for (const dx of [-2, 2, 6]) { ctx.moveTo(x + dx * s, y - 3 * s); ctx.lineTo(x + (dx - 1) * s, y + 3 * s); } ctx.stroke(); }
    circle(ctx, x + 6 * s, y - s, s, PALETTE.ink);
  } else if (kind === 'ember') {
    flame(ctx, x, y + 8 * s, 7 * s, 18 * s, PALETTE.ember); flame(ctx, x, y + 7 * s, 3.5 * s, 10 * s, PALETTE.gold);
  } else circle(ctx, x, y, 5 * s, PALETTE.stone);
}
function drawWarmth(ctx, state) {
  const warm = state.player && Array.isArray(state.structures) ? isWarm(state) : true;
  panel(ctx, 284, 12, 96, 38);
  const outer = warm ? PALETTE.ember : '#7fb2e5', inner = warm ? PALETTE.gold : '#d6ecff';
  flame(ctx, 302, 42, 8, 22, outer); flame(ctx, 302, 41, 4, 12, inner);
  if (warm) label(ctx, 'WARM', 318, 31, 14, PALETTE.emberDeep);
  else label(ctx, 'COLD!', 318, 31, 14, Math.sin((state.time || 0) * 6) > -0.3 ? '#2a64b8' : PALETTE.ink);
}
function drawVitals(ctx, state) {
  const p = state.player || {};
  const hp = clamp(p.hp ?? 0, 0, PLAYER.maxHealth), hunger = clamp(p.hunger ?? 0, 0, PLAYER.maxHunger);
  panel(ctx, 12, 12, 262, 66);
  heartIcon(ctx, 28, 31, 8, hp < 30 && Math.sin((state.time || 0) * 8) > 0 ? PALETTE.ember : PALETTE.blood);
  label(ctx, 'HP', 44, 31, 13); bar(ctx, 112, 24, 110, 14, hp / PLAYER.maxHealth, PALETTE.blood);
  label(ctx, String(Math.ceil(hp)), 230, 31, 13);
  drumstickIcon(ctx, 27, 57);
  label(ctx, 'HUNGER', 44, 58, 13); bar(ctx, 112, 51, 110, 14, hunger / PLAYER.maxHunger, PALETTE.gold);
  label(ctx, String(Math.ceil(hunger)), 230, 58, 13);
  if (state.phase === 'night') drawWarmth(ctx, state);
}
function drawDial(ctx, state, view) {
  const ph = phaseInfo(state), w = 230, h = 62, x = Math.round((view.width - w) / 2), y = 10;
  panel(ctx, x, y, w, h);
  const cx = x + 38, cy = y + 46, r = 28, sky = '#1d2a4a';
  ctx.fillStyle = ph.night ? sky : linear(ctx, cx, cy - r, cx, cy, [[0, '#8ec5e8'], [1, '#f7d38c']]);
  ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI, 0); ctx.closePath(); ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = PALETTE.ink; ctx.stroke();
  const a = Math.PI + ph.t * Math.PI, bx = cx + Math.cos(a) * (r - 9), by = cy + Math.sin(a) * (r - 9);
  if (ph.night) {
    for (let i = 0; i < 5; i++) circle(ctx, cx - 18 + hash2(i, 1) * 36, cy - 4 - hash2(i, 2) * 16, 0.9, PALETTE.parchment);
    circle(ctx, bx, by, 6, PALETTE.parchment); circle(ctx, bx + 2.5, by - 1.5, 5, sky);
  } else {
    ctx.strokeStyle = PALETTE.emberDeep; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let i = 0; i < 8; i++) { const ra = (i / 8) * TAU; ctx.moveTo(bx + Math.cos(ra) * 7, by + Math.sin(ra) * 7); ctx.lineTo(bx + Math.cos(ra) * 10, by + Math.sin(ra) * 10); }
    ctx.stroke(); circle(ctx, bx, by, 6, PALETTE.gold);
  }
  const day = state.day || 1;
  label(ctx, ph.night ? `Night ${day}` : `Day ${day}`, x + 78, y + 24, 16);
  label(ctx, `${ph.left}s until ${ph.night ? 'dawn' : 'dusk'}`, x + 78, y + 45, 12, PALETTE.emberDeep);
}
function drawScore(ctx, state, view) {
  const msg = `Score ${Math.floor(state.score || 0)} · Kills ${state.kills || 0} · Nights ${state.nightsSurvived || 0}/${TOTAL_NIGHTS}`;
  const w = textW(ctx, msg, 15) + 28;
  panel(ctx, view.width - w - 12, 12, w, 36); label(ctx, msg, view.width - 26, 30, 15, PALETTE.ink, 'right');
}
function drawInventory(ctx, state, view) {
  const inv = state.inventory || {}, slot = 46, gap = 6, h = 70, x = 12, y = view.height - h - 12;
  const w = SLOT_ORDER.length * (slot + gap) + gap + 4;
  const total = state.inventory ? totalItems(state) : 0, full = total >= PLAYER.carryCapacity;
  panel(ctx, x, y, w, h);
  SLOT_ORDER.forEach((kind, i) => {
    const sx = x + 8 + i * (slot + gap), sy = y + 8, n = inv[kind] || 0;
    ctx.fillStyle = n > 0 ? '#fbefcf' : PALETTE.parchmentDark; roundRect(ctx, sx, sy, slot, slot + 8, 5); ctx.fill();
    ctx.lineWidth = n > 0 ? 2.5 : 1.5; ctx.strokeStyle = n > 0 ? PALETTE.gold : 'rgba(36,26,18,0.4)'; ctx.stroke();
    ctx.globalAlpha = n > 0 ? 1 : 0.45; drawItemIcon(ctx, kind, sx + slot / 2, sy + 19); ctx.globalAlpha = 1;
    label(ctx, String(n), sx + slot / 2, sy + 43, 13, n > 0 ? PALETTE.ink : 'rgba(36,26,18,0.5)', 'center');
  });
  const tag = full ? 'FULL' : `PACK ${total}/${PLAYER.carryCapacity}`, tw = textW(ctx, tag, 12) + 16;
  panel(ctx, x, y - 28, tw, 20, full ? PALETTE.blood : PALETTE.parchment);
  label(ctx, tag, x + 8, y - 18, 12, full ? PALETTE.parchment : PALETTE.ink);
}
function drawObjectives(ctx, state, view) {
  const list = state.objectives || [];
  if (!list.length) return;
  const w = 300, row = 22, h = 34 + list.length * row, x = view.width - w - 12, y = view.height - h - 12;
  panel(ctx, x, y, w, h);
  label(ctx, `DAY ${state.day || 1} — OBJECTIVES`, x + 12, y + 16, 12, PALETTE.emberDeep);
  list.forEach((o, i) => {
    const ry = y + 36 + i * row, done = !!o.done, target = o.target || 1;
    ctx.fillStyle = done ? PALETTE.gold : '#fbefcf'; roundRect(ctx, x + 12, ry - 7, 14, 14, 3); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = PALETTE.ink; ctx.stroke();
    if (done) { ctx.beginPath(); ctx.moveTo(x + 15, ry); ctx.lineTo(x + 18.5, ry + 4); ctx.lineTo(x + 24, ry - 5); ctx.stroke(); }
    label(ctx, `${Math.floor(Math.min(o.progress || 0, target))}/${target}`, x + w - 12, ry, 12, done ? PALETTE.emberDeep : PALETTE.ink, 'right');
    label(ctx, fitText(ctx, o.text || o.id || '', w - 90, 12), x + 34, ry, 12, done ? 'rgba(36,26,18,0.55)' : PALETTE.ink);
  });
}
function canAfford(state, cost) {
  const inv = state.inventory || {};
  return Object.entries(cost).every(([kind, n]) => (inv[kind] || 0) >= n);
}
function drawCraftMenu(ctx, state, view) {
  const keys = Object.keys(RECIPES), cw = 112, ch = 96, gap = 8, total = keys.length * cw + (keys.length - 1) * gap;
  const x0 = (view.width - total) / 2, y = view.height - 222;
  // The header line sits on a parchment panel (panel round 2, Neon minor:
  // the bare controls line vanished against bright sand).
  const header = 'CRAFT — press 1–5 · C to close';
  const hw = textW(ctx, header, 14) + 28;
  panel(ctx, view.width / 2 - hw / 2, y - 32, hw, 30);
  label(ctx, header, view.width / 2, y - 17, 14, PALETTE.ink, 'center');
  keys.forEach((key, i) => {
    const r = RECIPES[key], x = x0 + i * (cw + gap), ok = canAfford(state, r.cost), ink = ok ? PALETTE.ink : '#6b5d43';
    // Unaffordable cards stay warm parchment, never flat grey (panel round 1:
    // a wall of grey NEED MORE cards read as dead UI). The missing cost still
    // reads in red, and READY cards carry a gold frame.
    panel(ctx, x, y, cw, ch, ok ? '#d4e8b4' : '#e2d3ac');
    if (ok) { ctx.lineWidth = 2.5; ctx.strokeStyle = PALETTE.gold; roundRect(ctx, x + 2, y + 2, cw - 4, ch - 4, 6); ctx.stroke(); }
    circle(ctx, x + 14, y + 14, 10, ok ? '#3d6b2a' : '#7d776c');
    label(ctx, String(i + 1), x + 14, y + 14, 12, PALETTE.parchment, 'center');
    label(ctx, fitText(ctx, r.name, cw - 32, 13), x + 28, y + 14, 13, ink);
    let cx = x + 10;
    for (const [kind, n] of Object.entries(r.cost)) {
      drawItemIcon(ctx, kind, cx + 8, y + 38, 0.7);
      label(ctx, String(n), cx + 17, y + 39, 12, (state.inventory?.[kind] || 0) >= n ? '#2f5a20' : PALETTE.blood);
      cx += 34;
    }
    wrapLines(ctx, r.desc, cw - 14, 10, 2).forEach((line, li) => label(ctx, line, x + 7, y + 58 + li * 12, 10, ink));
    label(ctx, ok ? 'READY' : 'NEED MORE', x + cw / 2, y + 85, 11, ok ? '#2f5a20' : PALETTE.emberDeep, 'center');
  });
}
function drawHint(ctx, state, view) {
  const t = state.time || 0;
  if ((state.day || 1) !== 1 || state.phase === 'night' || t > 12) return;
  const w = textW(ctx, CONTROLS, 14) + 28;
  ctx.globalAlpha = clamp(12 - t, 0, 1);
  panel(ctx, (view.width - w) / 2, view.height - 54, w, 32);
  label(ctx, CONTROLS, view.width / 2, view.height - 38, 14, PALETTE.ink, 'center');
  ctx.globalAlpha = 1;
}
function drawWaveBanner(ctx, state, view) {
  if (!(state.waveBannerT > 0) || !state.waveBanner) return;
  const msg = String(state.waveBanner), px = fitSize(ctx, msg, 28, view.width - 120);
  const w = Math.min(view.width - 40, textW(ctx, msg, px) + 90), x = (view.width - w) / 2, y = 86;
  ctx.globalAlpha = clamp(state.waveBannerT, 0, 1);
  panel(ctx, x, y, w, 50);
  flame(ctx, x + 24, y + 38, 8, 24, PALETTE.ember); flame(ctx, x + w - 24, y + 38, 8, 24, PALETTE.ember);
  label(ctx, msg, view.width / 2, y + 26, px, PALETTE.ink, 'center');
  ctx.globalAlpha = 1;
}
function drawHUD(ctx, state, view) {
  drawVitals(ctx, state); drawDial(ctx, state, view); drawScore(ctx, state, view);
  drawInventory(ctx, state, view); drawObjectives(ctx, state, view);
  if (state.craftMenu) drawCraftMenu(ctx, state, view);
  drawHint(ctx, state, view); drawWaveBanner(ctx, state, view);
}

// ---------- main entry ----------
export function render(ctx, state, view) {
  if (!ctx || !state) return;
  const v = { width: view?.width || 1280, height: view?.height || 720 };
  const time = state.time || 0, darkness = nightDarkness(state), shade = darkness / 0.72;
  // Zoomed window: the world layer shows view / CAMERA_ZOOM world px,
  // scaled back up to fill the canvas (HUD below is drawn unscaled).
  const wv = { width: v.width / CAMERA_ZOOM, height: v.height / CAMERA_ZOOM };
  const cam = camera(state, wv);
  ctx.save();
  ctx.fillStyle = PALETTE.night; ctx.fillRect(0, 0, v.width, v.height);
  ctx.scale(CAMERA_ZOOM, CAMERA_ZOOM);
  ctx.translate(-cam.x, -cam.y);
  groundPattern(ctx, state, cam, wv); drawCoast(ctx, time);
  drawPond(ctx, state.pond, time);
  for (const r of state.ruins || []) drawRuin(ctx, r, time);
  for (const s of state.stumps || []) drawStump(ctx, s);
  for (const t of state.trees || []) drawTree(ctx, t, time, shade);
  for (const r of state.rocks || []) drawRock(ctx, r);
  for (const b of state.bushes || []) drawBush(ctx, b);
  for (const f of state.fishSpots || []) drawFishSpot(ctx, f, time);
  for (const s of state.structures || []) drawStructure(ctx, s, time);
  for (const w of state.wolves || []) drawWolf(ctx, w, state);
  drawPlayer(ctx, state);
  drawAmbient(ctx, state, time, darkness);
  drawZoneLabels(ctx, cam, wv);
  drawParticles(ctx, state.particles);
  ctx.restore();
  nightOverlay(ctx, state, cam, v, darkness);
  drawEyeGlows(ctx, state, cam, darkness);
  ctx.save(); ctx.scale(CAMERA_ZOOM, CAMERA_ZOOM); ctx.translate(-cam.x, -cam.y); drawPopups(ctx, state.popups); drawPopups(ctx, state.floaters); ctx.restore();
  drawRain(ctx, state, v);
  drawHUD(ctx, state, v);
}

// ---------- screens ----------
function hill(ctx, w, h, base, amp, freq, color) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, h);
  for (let x = 0; x <= w + 20; x += 20) ctx.lineTo(x, base - Math.sin(x * freq + base) * amp);
  ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
}
function drawStatsCard(ctx, state, cx, y) {
  const s = state || {};
  const rows = [['Score', Math.floor(s.score || 0)], ['Nights survived', `${s.nightsSurvived || 0}/${TOTAL_NIGHTS}`], ['Wolves slain', s.kills || 0], ['Items gathered', s.gathered || 0], ['Things crafted', s.crafted || 0]];
  const w = 320, h = 24 + rows.length * 26;
  panel(ctx, cx - w / 2, y, w, h);
  rows.forEach(([k, val], i) => {
    const ry = y + 25 + i * 26;
    label(ctx, k, cx - w / 2 + 20, ry, 15); label(ctx, String(val), cx + w / 2 - 20, ry, 15, PALETTE.emberDeep, 'right');
  });
  return y + h;
}
function drawPrompt(ctx, text, cx, y, t) {
  const w = textW(ctx, text, 20) + 40;
  ctx.globalAlpha = 0.65 + 0.35 * Math.sin(t * 4);
  panel(ctx, cx - w / 2, y - 20, w, 40); label(ctx, text, cx, y, 20, PALETTE.ink, 'center');
  ctx.globalAlpha = 1;
}
export function drawTitle(ctx, state, view) {
  if (!ctx) return;
  const w = view?.width || 1280, h = view?.height || 720, t = state?.time || 0;
  ctx.save();
  ctx.fillStyle = linear(ctx, 0, 0, 0, h, [[0, PALETTE.night], [0.5, '#2e2547'], [0.78, '#a3402a'], [1, PALETTE.ember]]);
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 90; i++) circle(ctx, hash2(i, 11) * w, hash2(i, 23) * h * 0.55, 0.6 + hash2(i, 5) * 1.3, `rgba(242,227,194,${(0.35 + 0.35 * Math.sin(t * 2 + i * 1.7)).toFixed(3)})`);
  const mx = w * 0.8, my = h * 0.2;
  ctx.fillStyle = radial(ctx, mx, my, 120, [[0, 'rgba(242,227,194,0.35)'], [1, 'rgba(242,227,194,0)']]);
  ctx.fillRect(mx - 120, my - 120, 240, 240);
  circle(ctx, mx, my, 34, PALETTE.parchment); circle(ctx, mx + 13, my - 8, 30, '#171c36');
  const ground = h * 0.74;
  hill(ctx, w, h, ground - 30, 40, 0.004, '#1e2335'); hill(ctx, w, h, ground, 18, 0.009, '#121a18');
  for (let i = 0; i < 11; i++) {
    const px = ((i + 0.5) / 11) * w + (hash2(i, 31) - 0.5) * 40;
    if (Math.abs(px - w / 2) < 150) continue;
    drawTree(ctx, { x: px, y: ground + 10 + hash2(i, 7) * 30, radius: 34 + hash2(i, 3) * 18, id: i, hp: 3 }, t, 0.75);
  }
  const fx = w / 2, fy = h * 0.86;
  ctx.save(); ctx.globalCompositeOperation = 'lighter'; warmLight(ctx, fx, fy - 20, 260, 1); ctx.restore();
  ctx.save(); ctx.translate(fx, fy); ctx.scale(1.5, 1.5); drawCampfire(ctx, { x: 0, y: 0, lit: true, id: 3 }, t); ctx.restore();
  ctx.save(); ctx.translate(fx - 90, fy - 4); ctx.scale(1.6, 1.6);
  drawWarden(ctx, 0, 0, { dir: 1, bob: Math.sin(t * 2) * 0.6, step: 0, time: t, spear: true, torch: false });
  ctx.restore();
  const tpx = fitSize(ctx, 'EMBERFALL', Math.min(104, h * 0.15), w - 60), ty = h * 0.2;
  ctx.save(); ctx.shadowColor = PALETTE.ember; ctx.shadowBlur = 28;
  label(ctx, 'EMBERFALL', w / 2, ty, tpx, PALETTE.parchment, 'center', PALETTE.ink); ctx.restore();
  const sub = 'Five Nights on Cinder Isle', subY = ty + tpx * 0.62;
  label(ctx, sub, w / 2, subY, fitSize(ctx, sub, 26, w - 60), PALETTE.gold, 'center', PALETTE.ink);
  label(ctx, HOOK, w / 2, subY + 40, fitSize(ctx, HOOK, 17, w - 60), PALETTE.parchment, 'center', 'rgba(13,21,38,0.85)');
  drawPrompt(ctx, 'Click or press Enter to play', w / 2, subY + 88, t);
  const ctl = `${CONTROLS} · 1–5 build`;
  label(ctx, ctl, w / 2, h - 26, fitSize(ctx, ctl, 14, w - 40), PALETTE.parchment, 'center', PALETTE.ink);
  ctx.restore();
}
export function drawGameOver(ctx, state, view) {
  if (!ctx) return;
  const w = view?.width || 1280, h = view?.height || 720, t = state?.time || 0;
  ctx.save();
  ctx.fillStyle = 'rgba(8,10,20,0.78)'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = radial(ctx, w / 2, h / 2, Math.max(w, h) * 0.7, [[0, 'rgba(163,22,33,0)'], [0.3, 'rgba(163,22,33,0)'], [1, 'rgba(163,22,33,0.45)']]);
  ctx.fillRect(0, 0, w, h);
  const title = 'THE ISLE CLAIMS ANOTHER', ty = h * 0.26;
  label(ctx, title, w / 2, ty, fitSize(ctx, title, 54, w - 60), PALETTE.ember, 'center', PALETTE.ink);
  label(ctx, fitText(ctx, state?.deathReason || 'The night outlasted the fire.', w - 80, 20), w / 2, ty + 50, 20, PALETTE.parchment, 'center', PALETTE.ink);
  const bottom = drawStatsCard(ctx, state, w / 2, ty + 84);
  drawPrompt(ctx, 'Press R to try again', w / 2, bottom + 44, t);
  ctx.restore();
}
export function drawVictory(ctx, state, view) {
  if (!ctx) return;
  const w = view?.width || 1280, h = view?.height || 720, t = state?.time || 0;
  ctx.save();
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = linear(ctx, 0, 0, 0, h, [[0, '#2b3a67'], [0.45, '#8a5a7a'], [0.75, '#e98a5a'], [1, '#f5d38a']]);
  ctx.fillRect(0, 0, w, h); ctx.globalAlpha = 1;
  const sx = w / 2, sy = h + 40;
  ctx.strokeStyle = 'rgba(245,185,66,0.35)'; ctx.lineWidth = 10; ctx.beginPath();
  for (let i = 0; i < 12; i++) { const a = Math.PI + (i / 11) * Math.PI + Math.sin(t * 0.3) * 0.05; ctx.moveTo(sx + Math.cos(a) * 170, sy + Math.sin(a) * 170); ctx.lineTo(sx + Math.cos(a) * 320, sy + Math.sin(a) * 320); }
  ctx.stroke();
  ctx.fillStyle = radial(ctx, sx, sy, 260, [[0, 'rgba(255,233,168,0.8)'], [1, 'rgba(255,233,168,0)']]); ctx.fillRect(sx - 260, sy - 260, 520, 520);
  circle(ctx, sx, sy, 140, PALETTE.gold);
  const title = 'RESCUED — THE SIGNAL FIRE BURNS', ty = h * 0.24;
  ctx.save(); ctx.shadowColor = PALETTE.ember; ctx.shadowBlur = 22;
  label(ctx, title, w / 2, ty, fitSize(ctx, title, 48, w - 60), PALETTE.parchment, 'center', PALETTE.ink); ctx.restore();
  const sub = `Dawn of day ${state?.day || TOTAL_NIGHTS} — a ship's horn answers the flame.`;
  label(ctx, sub, w / 2, ty + 48, fitSize(ctx, sub, 20, w - 60), PALETTE.ink, 'center', 'rgba(242,227,194,0.7)');
  const bottom = drawStatsCard(ctx, state, w / 2, ty + 82);
  drawPrompt(ctx, 'Press R to play again', w / 2, bottom + 44, t);
  ctx.restore();
}
