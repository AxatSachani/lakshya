// Generates a set of loud, well-designed notification WAV files into
// static/sounds/. Run once (or re-run if you change the algorithms).
//
//   node scripts/generate-sounds.mjs
//
// Files produced (16-bit mono, 44.1 kHz):
//   chime.wav — bell-like major-triad chime (default)
//   beep.wav  — classic 2-note beep-beep (attention-grabbing)
//   ding.wav  — single crisp ding
//   alert.wav — urgent 3-note ascending (critical alerts)
//   soft.wav  — gentle low-priority tap
//   pop.wav   — quick pop (for medium)
//
// All normalized to just below clipping so they play as loud as any
// system alert sound at the same output volume.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, '..', 'static', 'sounds');
fs.mkdirSync(OUT_DIR, { recursive: true });

const SR = 44100;

// ── low-level helpers ──────────────────────────────────────────────────

function writeWav(filename, samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);   // PCM
  buf.writeUInt16LE(1, 22);   // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  fs.writeFileSync(path.join(OUT_DIR, filename), buf);
  console.log(`  ✓ ${filename}  (${(n / SR).toFixed(2)}s, ${(buf.length / 1024).toFixed(1)} KB)`);
}

function normalize(arr, target = 0.94) {
  let peak = 0;
  for (const v of arr) if (Math.abs(v) > peak) peak = Math.abs(v);
  if (peak === 0) return arr;
  const k = target / peak;
  for (let i = 0; i < arr.length; i++) arr[i] *= k;
  return arr;
}

// ADSR-ish exponential envelope: fast attack, then exp decay.
function envExpDecay(t, attack, decay) {
  if (t < attack) return t / attack;
  return Math.exp(-((t - attack) / decay));
}

// Additive synth of a chord (list of freq/gain pairs) + envelope
function additive(dur, chord, envFn) {
  const n = Math.floor(SR * dur);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = 0;
    for (const { f, g } of chord) s += Math.sin(2 * Math.PI * f * t) * g;
    out[i] = s * envFn(t);
  }
  return out;
}

// Concatenate & optionally cross-fade a list of buffers with delays
function assemble(segments, totalDur) {
  const n = Math.floor(SR * totalDur);
  const out = new Float32Array(n);
  for (const { start, samples } of segments) {
    const off = Math.floor(SR * start);
    for (let i = 0; i < samples.length && off + i < n; i++) {
      out[off + i] += samples[i];
    }
  }
  return out;
}

// A soft-clip / saturation for perceived loudness
function softClip(arr, amount = 1.4) {
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i] * amount;
    arr[i] = Math.tanh(x);
  }
  return arr;
}

// ── sound designs ──────────────────────────────────────────────────────

// CHIME — pleasant A major triad bell (A5, C#6, E6)
function chime() {
  const chord = [
    { f: 880,     g: 1.0 },
    { f: 1108.73, g: 0.7 },
    { f: 1318.51, g: 0.5 },
    { f: 1760,    g: 0.35 },
  ];
  const s = additive(1.4, chord, (t) => envExpDecay(t, 0.003, 0.45));
  softClip(s, 1.3);
  return normalize(s);
}

// BEEP — classic 2-note beep-beep
function beep() {
  const one = additive(0.14, [{ f: 900, g: 1.0 }, { f: 1800, g: 0.35 }],
    (t) => envExpDecay(t, 0.005, 0.06));
  const two = additive(0.14, [{ f: 1200, g: 1.0 }, { f: 2400, g: 0.35 }],
    (t) => envExpDecay(t, 0.005, 0.06));
  const combined = assemble([
    { start: 0.00, samples: one },
    { start: 0.20, samples: two },
  ], 0.38);
  softClip(combined, 1.6);
  return normalize(combined);
}

// DING — single crisp bright ding
function ding() {
  const chord = [
    { f: 1200, g: 1.0 },
    { f: 1800, g: 0.6 },
    { f: 2400, g: 0.35 },
    { f: 3200, g: 0.2 },
  ];
  const s = additive(0.5, chord, (t) => envExpDecay(t, 0.002, 0.12));
  softClip(s, 1.4);
  return normalize(s);
}

// ALERT — urgent 3-note ascending
function alert() {
  const t1 = additive(0.16, [{ f: 660, g: 1.0 }, { f: 1320, g: 0.4 }],
    (t) => envExpDecay(t, 0.005, 0.08));
  const t2 = additive(0.16, [{ f: 880, g: 1.0 }, { f: 1760, g: 0.4 }],
    (t) => envExpDecay(t, 0.005, 0.08));
  const t3 = additive(0.22, [{ f: 1200, g: 1.0 }, { f: 2400, g: 0.5 }, { f: 3600, g: 0.25 }],
    (t) => envExpDecay(t, 0.005, 0.10));
  const combined = assemble([
    { start: 0.00, samples: t1 },
    { start: 0.22, samples: t2 },
    { start: 0.44, samples: t3 },
  ], 0.75);
  softClip(combined, 1.7);
  return normalize(combined);
}

// SOFT — gentle low-priority quick tap
function soft() {
  const s = additive(0.20, [{ f: 660, g: 1.0 }, { f: 990, g: 0.25 }],
    (t) => envExpDecay(t, 0.005, 0.08));
  softClip(s, 1.2);
  return normalize(s, 0.75); // slightly quieter so 'soft' actually is
}

// POP — very short mid-priority pop
function pop() {
  const s = additive(0.10, [{ f: 800, g: 1.0 }, { f: 1600, g: 0.4 }],
    (t) => envExpDecay(t, 0.002, 0.04));
  softClip(s, 1.5);
  return normalize(s);
}

// ── run ────────────────────────────────────────────────────────────────

console.log(`Generating notification sounds → ${OUT_DIR}`);
writeWav('chime.wav', chime());
writeWav('beep.wav',  beep());
writeWav('ding.wav',  ding());
writeWav('alert.wav', alert());
writeWav('soft.wav',  soft());
writeWav('pop.wav',   pop());
console.log('Done.');
