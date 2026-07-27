// Notification sound playback via HTMLAudioElement (louder than Web Audio
// synthesis because it uses the OS audio pipeline). Sounds are pre-generated
// WAV files in static/sounds/. If HTMLAudio fails or user picks 'synth',
// falls back to on-the-fly Web Audio synthesis.

import { get } from 'svelte/store';
import { browser } from '$app/environment';
import { base } from '$app/paths';
import { notificationPrefs, type Priority, type SoundName } from './prefs';

// ── HTMLAudio path (default) ───────────────────────────────────────────

// Pre-loaded pool per sound so rapid consecutive notifications don't clip
// (audio elements can't overlap themselves). 2 clones each = handles bursts.
type Pool = { url: string; els: HTMLAudioElement[]; next: number };
const pools: Partial<Record<SoundName, Pool>> = {};

function ensurePool(name: SoundName): Pool | null {
  if (!browser) return null;
  if (name === 'synth') return null;
  if (pools[name]) return pools[name]!;
  const url = `${base}/sounds/${name}.wav`;
  const els: HTMLAudioElement[] = [];
  for (let i = 0; i < 2; i++) {
    const a = new Audio(url);
    a.preload = 'auto';
    els.push(a);
  }
  const pool: Pool = { url, els, next: 0 };
  pools[name] = pool;
  return pool;
}

function playFromPool(pool: Pool, volume: number) {
  const el = pool.els[pool.next];
  pool.next = (pool.next + 1) % pool.els.length;
  try {
    el.currentTime = 0;
    el.volume = Math.max(0, Math.min(1, volume));
    const p = el.play();
    if (p && typeof p.catch === 'function') p.catch(() => { /* autoplay blocked */ });
    return true;
  } catch { return false; }
}

// ── Web Audio synth (fallback) ─────────────────────────────────────────

let ctx: AudioContext | null = null;
let masterOut: GainNode | null = null;
let compressor: DynamicsCompressorNode | null = null;
let shaper: WaveShaperNode | null = null;

function makeSoftClipCurve(amount = 4): Float32Array {
  const n = 44100, curve = new Float32Array(n);
  const k = amount;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((3 + k) * x * 20 * Math.PI / 180) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}
function initGraph(c: AudioContext) {
  masterOut = c.createGain();
  masterOut.gain.value = 1.0;
  compressor = c.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-14, c.currentTime);
  compressor.knee.setValueAtTime(6, c.currentTime);
  compressor.ratio.setValueAtTime(12, c.currentTime);
  compressor.attack.setValueAtTime(0.003, c.currentTime);
  compressor.release.setValueAtTime(0.2, c.currentTime);
  shaper = c.createWaveShaper();
  shaper.curve = makeSoftClipCurve(4);
  shaper.oversample = '4x';
  shaper.connect(compressor).connect(masterOut).connect(c.destination);
}
function getCtx(): AudioContext | null {
  if (!browser) return null;
  if (ctx) return ctx;
  const Ctor = (window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
  if (!Ctor) return null;
  try { ctx = new Ctor(); initGraph(ctx); return ctx; } catch { return null; }
}

function synthTone(c: AudioContext, freq: number, t0: number, dur: number, peak: number) {
  if (!shaper) return;
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(peak, t0 + 0.005);
  env.gain.setValueAtTime(peak, t0 + dur * 0.6);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

  const mk = (type: OscillatorType, mult: number, g: number) => {
    const osc = c.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq * mult, t0);
    const gn = c.createGain(); gn.gain.value = g;
    osc.connect(gn).connect(env);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  };
  mk('square', 1, 0.35);
  mk('triangle', 2, 0.30);
  mk('sine', 3, 0.20);
  env.connect(shaper);
}

function synthAlert(side: 'bull' | 'bear' | 'neutral', priority: Priority, volume: number) {
  const c = getCtx();
  if (!c || !masterOut) return;
  if (c.state === 'suspended') c.resume().catch(() => {});
  masterOut.gain.setValueAtTime(0.85 + 0.15 * volume, c.currentTime);
  const peakByPriority: Record<Priority, number> = {
    critical: 1.0, high: 0.9, medium: 0.7, low: 0.5, info: 0.4,
  };
  const peak = peakByPriority[priority] * volume;
  const now = c.currentTime + 0.01;
  const [f1, f2, f3] = side === 'bull' ? [800, 1200, 1600]
    : side === 'bear' ? [900, 600, 450]
      : [880, 660, 990];
  if (priority === 'critical') {
    synthTone(c, f1, now,        0.18, peak);
    synthTone(c, f2, now + 0.22, 0.18, peak);
    synthTone(c, f3, now + 0.44, 0.24, peak);
  } else if (priority === 'high') {
    synthTone(c, f1, now,        0.16, peak);
    synthTone(c, f2, now + 0.15, 0.18, peak);
  } else {
    synthTone(c, f1, now, priority === 'medium' ? 0.16 : 0.10, peak);
  }
}

// Per-sound "typical duration" (ms) — used to schedule the gap between
// repeats. Shorter sounds get a longer gap so the second play is a distinct
// tap, not overlapping.
const SOUND_DURATION_MS: Record<Exclude<SoundName, 'synth'>, number> = {
  chime: 1400,
  beep:  380,
  ding:  500,
  alert: 750,
  soft:  200,
  pop:   100,
};
function repeatGapMs(name: SoundName): number {
  if (name === 'synth') return 550;
  const d = SOUND_DURATION_MS[name] || 400;
  // For long tones let them overlap slightly — perceived as a rich double tap.
  // For short tones leave a clear silent gap ~350ms.
  return Math.max(350, Math.min(d + 80, 700));
}

// ── public API ────────────────────────────────────────────────────────

/** Play the sound the user picked for this priority. */
export function playAlert(
  side: 'bull' | 'bear' | 'neutral' = 'neutral',
  priority: Priority = 'high',
) {
  const prefs = get(notificationPrefs);
  const volume = Math.max(0, Math.min(1, prefs.volume));
  if (volume <= 0.005) return;

  // Pick the sound for this priority (map info→low)
  const pKey: 'critical' | 'high' | 'medium' | 'low' =
    priority === 'info' ? 'low' : priority;
  const soundName = prefs.soundChoice[pKey];
  const repeats = Math.max(1, Math.min(3, prefs.soundRepeats || 1));
  const gap = repeatGapMs(soundName);

  const playOnce = () => {
    if (soundName === 'synth') { synthAlert(side, priority, volume); return; }
    const pool = ensurePool(soundName);
    if (!pool) { synthAlert(side, priority, volume); return; }
    const ok = playFromPool(pool, volume);
    if (!ok) synthAlert(side, priority, volume);
  };

  playOnce();
  for (let i = 1; i < repeats; i++) {
    setTimeout(playOnce, gap * i);
  }
}

/** Play a specific sound by name at test volume — used by the settings picker. */
export function playSoundByName(name: SoundName) {
  const prefs = get(notificationPrefs);
  const volume = Math.max(0, Math.min(1, prefs.volume));
  if (volume <= 0.005) return;
  if (name === 'synth') { synthAlert('neutral', 'high', volume); return; }
  const pool = ensurePool(name);
  if (pool) playFromPool(pool, volume);
}

/** Legacy: high-priority neutral test tone. */
export function playTestTone() {
  const prefs = get(notificationPrefs);
  playSoundByName(prefs.soundChoice.high);
}

// Prime audio context inside a user gesture so autoplay policy clears.
export function unlockAudio() {
  const c = getCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => { /* ignore */ });
  // Also prime an HTMLAudio element — some browsers need one .play() gesture
  const pool = ensurePool('pop');
  if (pool) {
    const el = pool.els[0];
    try {
      el.volume = 0;
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      setTimeout(() => { try { el.pause(); el.currentTime = 0; el.volume = 1; } catch {} }, 30);
    } catch { /* ignore */ }
  }
}
