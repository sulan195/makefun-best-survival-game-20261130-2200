// Tiny WebAudio synth — no audio files. Every sound is generated, so the game
// stays offline and dependency-free. All sounds are optional: audio.init() is
// called on the first user gesture; failures are swallowed silently.
let ctx = null;
let muted = false;
let crackleTimer = null;

export function isMuted() {
  return muted;
}
export function toggleMute() {
  muted = !muted;
  return muted;
}

function ensure() {
  if (ctx) return ctx;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  } catch {
    ctx = null;
  }
  return ctx;
}

/** Short filtered noise burst / tone. `spec`: {type, freq, freqEnd, dur, gain, noise}. */
function blip(spec) {
  if (muted) return;
  const ac = ensure();
  if (!ac || ac.state === 'suspended') return;
  try {
    const t = ac.currentTime;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(spec.gain ?? 0.15, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (spec.dur ?? 0.12));
    g.connect(ac.destination);
    if (spec.noise) {
      const len = Math.max(1, Math.floor(ac.sampleRate * (spec.dur ?? 0.12)));
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const f = ac.createBiquadFilter();
      f.type = spec.filter ?? 'lowpass';
      f.frequency.value = spec.freq ?? 800;
      src.connect(f);
      f.connect(g);
      src.start(t);
    } else {
      const o = ac.createOscillator();
      o.type = spec.type ?? 'sine';
      o.frequency.setValueAtTime(spec.freq ?? 440, t);
      if (spec.freqEnd) o.frequency.exponentialRampToValueAtTime(spec.freqEnd, t + (spec.dur ?? 0.12));
      o.connect(g);
      o.start(t);
      o.stop(t + (spec.dur ?? 0.12) + 0.02);
    }
  } catch {
    // Audio must never break the game.
  }
}

export const sfx = {
  chop() { blip({ noise: true, freq: 500, dur: 0.09, gain: 0.25 }); },
  pickup() { blip({ type: 'sine', freq: 660, freqEnd: 990, dur: 0.1, gain: 0.12 }); },
  craft() { blip({ type: 'triangle', freq: 330, freqEnd: 520, dur: 0.18, gain: 0.16 }); blip({ type: 'sine', freq: 880, dur: 0.12, gain: 0.07 }); },
  eat() { blip({ type: 'sine', freq: 300, freqEnd: 180, dur: 0.14, gain: 0.14 }); },
  hit() { blip({ noise: true, freq: 300, dur: 0.12, gain: 0.3 }); },
  hurt() { blip({ type: 'sawtooth', freq: 160, freqEnd: 70, dur: 0.25, gain: 0.2 }); },
  growl() { blip({ type: 'sawtooth', freq: 90, freqEnd: 55, dur: 0.5, gain: 0.12 }); },
  wolfDie() { blip({ type: 'square', freq: 220, freqEnd: 40, dur: 0.3, gain: 0.12 }); },
  error() { blip({ type: 'square', freq: 140, dur: 0.12, gain: 0.1 }); },
  dawn() { [523, 659, 784].forEach((f, i) => setTimeout(() => blip({ type: 'sine', freq: f, dur: 0.25, gain: 0.1 }), i * 120)); },
  victory() { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => blip({ type: 'triangle', freq: f, dur: 0.3, gain: 0.14 }), i * 150)); },
  fireLit() { blip({ noise: true, freq: 1200, dur: 0.35, gain: 0.14 }); },
};

/** Soft looping fire crackle while near a lit campfire. Call each frame with proximity 0..1. */
export function fireCrackle(proximity) {
  if (muted || proximity <= 0.05) return;
  const now = performance.now();
  if (crackleTimer && now - crackleTimer < 260) return;
  crackleTimer = now;
  blip({ noise: true, freq: 900 + Math.random() * 900, dur: 0.05, gain: 0.05 * proximity });
}
