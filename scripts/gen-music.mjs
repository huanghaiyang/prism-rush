// PRISM RUSH · 原创演示曲生成器
// 纯 Node.js 合成 4 首与四个场景一一对应的电子曲目（32kHz · 立体声 · 16-bit WAV）
// 并输出 public/music/manifest.json（BPM / 时长 / 波形包络 / 元数据）
// 用法：node scripts/gen-music.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'music');
const SR = 32000;
const BARS = 24;
const TAU = Math.PI * 2;

fs.mkdirSync(OUT_DIR, { recursive: true });

// ───────────────────────── 基础工具 ─────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ───────────────────────── 乐器合成 ─────────────────────────
function addKick(L, R, t0, gain = 1) {
  const i0 = Math.floor(t0 * SR);
  const n = Math.floor(0.34 * SR);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 46 + 138 * Math.exp(-t * 36) + 28 * Math.exp(-t * 9);
    phase += (TAU * f) / SR;
    let s = Math.sin(phase) * Math.exp(-t * 9.5) * Math.min(1, t * 900);
    if (i < 50) s += (Math.random() * 2 - 1) * 0.22 * (1 - i / 50);
    s = Math.tanh(s * 1.5) * 0.78 * gain;
    const k = i0 + i;
    if (k >= 0 && k < L.length) { L[k] += s; R[k] += s; }
  }
}

function addSnare(L, R, t0, gain = 1, opts = {}) {
  const i0 = Math.floor(t0 * SR);
  const dur = opts.dur || 0.24;
  const n = Math.floor(dur * SR);
  let prev = 0;
  const toneF = opts.tone || 190;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = Math.random() * 2 - 1;
    const hp = x - prev * 0.6; prev = x;
    const env = Math.exp(-t * (opts.decay || 19));
    let s = hp * env * 0.72 + Math.sin(TAU * toneF * t * (1 - t * 0.7)) * Math.exp(-t * 30) * 0.42;
    s *= gain * 0.9;
    const k = i0 + i;
    if (k >= 0 && k < L.length) { L[k] += s; R[k] += s * 0.96; }
  }
}

function addHat(L, R, t0, gain = 1, decay = 0.032, pan = 0.12) {
  const i0 = Math.floor(t0 * SR);
  const n = Math.floor(decay * 5 * SR);
  let prev = 0;
  const gl = 1 - Math.max(0, pan), gr = 1 + Math.min(0, pan);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = Math.random() * 2 - 1;
    const hp = x - prev; prev = x;
    const s = hp * Math.exp(-t / decay) * gain * 0.5;
    const k = i0 + i;
    if (k >= 0 && k < L.length) { L[k] += s * gl; R[k] += s * gr; }
  }
}

function addBass(L, R, t0, dur, freq, gain = 1, opts = {}) {
  const i0 = Math.floor(t0 * SR);
  const n = Math.floor((dur + 0.08) * SR);
  const cutoff = opts.cutoff || 480;
  const sawMix = opts.sawMix ?? 0.75;
  const a = 1 - Math.exp((-TAU * cutoff) / SR);
  let ph = 0, lp = 0, lp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += freq / SR; if (ph >= 1) ph -= 1;
    const saw = ph * 2 - 1;
    const sub = Math.sin(TAU * ph);
    let env;
    if (t < dur) env = Math.min(1, t * 220) * (0.72 + 0.28 * Math.exp(-t * 14));
    else env = 0.72 * Math.exp(-(t - dur) * 42);
    const cut = a * (0.55 + 0.75 * env);
    const x = saw * sawMix + sub * (1 - sawMix * 0.7);
    lp += (x - lp) * cut; lp2 += (lp - lp2) * cut;
    const s = Math.tanh((lp2 * 1.2 + sub * 0.25) * 1.25) * env * gain * 0.62;
    const k = i0 + i;
    if (k >= 0 && k < L.length) { L[k] += s; R[k] += s; }
  }
}

function addPluck(L, R, t0, freq, gain = 1, opts = {}) {
  const dur = opts.dur || 0.26;
  const wave = opts.wave || 'tri';
  const pan = opts.pan || 0;
  const decay = opts.decay || 9.5;
  const i0 = Math.floor(t0 * SR);
  const n = Math.floor(dur * SR);
  let ph = 0;
  const gl = 1 - Math.max(0, pan) * 0.7, gr = 1 + Math.min(0, pan) * 0.7;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += freq / SR; if (ph >= 1) ph -= 1;
    let w;
    if (wave === 'sq') w = ph < 0.5 ? 1 : -1;
    else if (wave === 'saw') w = ph * 2 - 1;
    else if (wave === 'sine') w = Math.sin(TAU * ph);
    else w = 1 - 4 * Math.abs(ph - 0.5);
    // 轻微的八度叠加让拨弦更亮
    const w2 = Math.sin(TAU * ph * 2) * 0.28;
    const env = Math.min(1, t * 420) * Math.exp(-t * decay) * (1 - Math.pow(t / dur, 6));
    const s = (w * 0.8 + w2) * env * gain * 0.55;
    const k = i0 + i;
    if (k >= 0 && k < L.length) { L[k] += s * gl; R[k] += s * gr; }
  }
}

function addPad(L, R, t0, dur, notes, gain = 1, opts = {}) {
  const cutoff = opts.cutoff || 880;
  const attack = opts.attack ?? 0.9, release = opts.release ?? 1.3;
  const i0 = Math.floor(t0 * SR);
  const n = Math.floor((dur + release) * SR);
  const a = 1 - Math.exp((-TAU * cutoff) / SR);
  for (let ni = 0; ni < notes.length; ni++) {
    const freq = mtof(notes[ni]);
    const detune = [0.9975, 1.0032];
    const panv = [-0.32, 0.32];
    for (let v = 0; v < 2; v++) {
      const f = freq * detune[v];
      const gl = 1 - Math.max(0, panv[v]) * 0.8, gr = 1 + Math.min(0, panv[v]) * 0.8;
      let ph = (ni * 0.37 + v * 0.21) % 1, lp = 0;
      const inc = f / SR;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        ph += inc; if (ph >= 1) ph -= 1;
        const saw = ph * 2 - 1;
        lp += (saw - lp) * a;
        let env;
        if (t < attack) env = t / attack;
        else if (t < dur) env = 1;
        else env = Math.max(0, 1 - (t - dur) / release);
        env = env * env * (3 - 2 * env);
        const s = (lp * 0.75 + Math.sin(TAU * ph) * 0.25) * env * gain * 0.2;
        const k = i0 + i;
        if (k >= 0 && k < L.length) { L[k] += s * gl; R[k] += s * gr; }
      }
    }
  }
}

function addRiser(L, R, t0, dur, gain = 1) {
  const i0 = Math.floor(t0 * SR);
  const n = Math.floor(dur * SR);
  let lp = 0, bp = 0;
  for (let i = 0; i < n; i++) {
    const k = i / n;
    const x = Math.random() * 2 - 1;
    const cut = 0.02 + k * k * 0.5;
    lp += (x - lp) * cut;
    bp += (lp - bp) * 0.3;
    const env = Math.pow(k, 2.2) * (1 - Math.pow(k, 9));
    const s = bp * env * gain * 0.5;
    const kk = i0 + i;
    if (kk >= 0 && kk < L.length) { L[kk] += s; R[kk] += s; }
  }
}

// ───────────────────────── 曲目定义 ─────────────────────────
// chords：每 2 小节换一次和弦，tones 为相对根音的半音偏移
const TRACKS = [
  {
    id: 'astral-drift', file: 'astral_drift.wav', title: '星环漫游', en: 'ASTRAL DRIFT',
    bpm: 124, scene: 'astral', seed: 12401,
    desc: '深空合成器浪潮 · 适合在星环回廊中起舞',
    chords: [
      { root: 45, tones: [0, 3, 7, 10, 14, 15] },  // Am9
      { root: 41, tones: [0, 4, 7, 11, 14, 16] },  // Fmaj9
      { root: 48, tones: [0, 4, 7, 11, 14, 16] },  // Cmaj9
      { root: 43, tones: [0, 4, 7, 10, 14, 17] },  // G9sus
    ],
    kick: 'four', kickGain: 0.86, snare: 0.62, snareTone: 200, hat: 'eighth', hatGain: 0.55,
    bass: 'pulse8', bassOct: 1, bassCut: 460, bassSaw: 0.5, bassGain: 0.8,
    arp: [0, 2, 4, 2, 1, 3, 5, 3, 0, 2, 4, 5, 4, 2, 3, 1], arpWave: 'tri', arpGain: 0.72, arpOct: 24, arpEcho: 0.46, arpDecay: 8.2,
    lead: 'sine', leadGain: 0.78, padGain: 1.1, padCut: 980, swing: 0.06, introArp: true,
  },
  {
    id: 'solar-pulse', file: 'solar_pulse.wav', title: '熔金脉冲', en: 'SOLAR PULSE',
    bpm: 132, scene: 'solar', seed: 13202,
    desc: '滚烫的锯齿波与金属鼓点 · 炽烈如熔金',
    chords: [
      { root: 38, tones: [0, 3, 7, 10, 12, 15] },  // Dm7
      { root: 34, tones: [0, 4, 7, 11, 12, 16] },  // Bbmaj7
      { root: 41, tones: [0, 4, 7, 11, 12, 16] },  // Fmaj7
      { root: 36, tones: [0, 4, 7, 10, 12, 16] },  // C7
    ],
    kick: 'four', kickGain: 1.0, snare: 0.82, snareTone: 172, hat: 'sixteenth', hatGain: 0.62,
    bass: 'drive16', bassOct: 1, bassCut: 620, bassSaw: 0.86, bassGain: 0.95,
    arp: [0, 0, 3, 1, 0, 2, 4, 2, 0, 0, 3, 1, 5, 4, 2, 3], arpWave: 'saw', arpGain: 0.62, arpOct: 24, arpEcho: 0.34, arpDecay: 11,
    lead: 'sq', leadGain: 0.72, padGain: 0.8, padCut: 1150, swing: 0, introArp: true,
  },
  {
    id: 'neon-runner', file: 'neon_runner.wav', title: '霓虹疾走', en: 'NEON RUNNER',
    bpm: 140, scene: 'neon', seed: 14003,
    desc: '赛博合成器浪潮 · 140 BPM 的夜色疾走',
    chords: [
      { root: 40, tones: [0, 3, 7, 10, 12, 15] },  // Em7
      { root: 36, tones: [0, 4, 7, 11, 12, 14] },  // Cmaj9
      { root: 43, tones: [0, 4, 7, 11, 12, 14] },  // Gmaj7
      { root: 38, tones: [0, 4, 7, 10, 12, 14] },  // D9
    ],
    kick: 'four', kickGain: 1.0, snare: 0.78, snareTone: 188, hat: 'sixteenth', hatGain: 0.68,
    bass: 'octave16', bassOct: 1, bassCut: 560, bassSaw: 0.8, bassGain: 0.92,
    arp: [0, 2, 5, 3, 1, 4, 2, 0, 0, 2, 5, 4, 3, 1, 2, 4], arpWave: 'sq', arpGain: 0.6, arpOct: 24, arpEcho: 0.5, arpDecay: 10,
    lead: 'saw', leadGain: 0.66, padGain: 0.78, padCut: 1000, swing: 0, introArp: true,
  },
  {
    id: 'emerald-bloom', file: 'emerald_bloom.wav', title: '翡翠绽放', en: 'EMERALD BLOOM',
    bpm: 128, scene: 'emerald', seed: 12804,
    desc: '水晶拨弦与极光铺底 · 如梦似幻的原初花园',
    chords: [
      { root: 42, tones: [0, 3, 7, 10, 14, 15] },  // F#m9
      { root: 38, tones: [0, 4, 7, 11, 14, 16] },  // Dmaj9
      { root: 45, tones: [0, 4, 7, 11, 14, 16] },  // Amaj9
      { root: 40, tones: [0, 4, 7, 10, 14, 17] },  // E9sus
    ],
    kick: 'soft4', kickGain: 0.82, snare: 0.6, snareTone: 214, hat: 'eighth', hatGain: 0.52,
    bass: 'pulse8', bassOct: 1, bassCut: 430, bassSaw: 0.42, bassGain: 0.8,
    arp: [0, 3, 1, 4, 2, 5, 3, 1, 0, 3, 2, 4, 5, 3, 1, 2], arpWave: 'tri', arpGain: 0.74, arpOct: 24, arpEcho: 0.56, arpDecay: 7.4,
    lead: 'tri', leadGain: 0.82, padGain: 1.2, padCut: 1080, swing: 0.1, introArp: true,
  },
];

// ───────────────────────── 作曲与渲染 ─────────────────────────
function makeLeadSeq(rng, chords) {
  // 4 小节乐句（8 分音符网格 32 步），每步为 { tone, oct } 或 null
  const seq = new Array(32).fill(null);
  const rhythm = [1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1];
  let lastTone = 2;
  for (let i = 0; i < 32; i++) {
    if (!rhythm[i]) continue;
    const r = rng();
    let tone;
    if (r < 0.42) tone = lastTone + (rng() < 0.5 ? 1 : -1);
    else if (r < 0.8) tone = Math.floor(rng() * 6);
    else tone = 0;
    tone = clamp(tone, 0, 5);
    const oct = rng() < 0.26 ? 1 : 0;
    seq[i] = { tone, oct };
    lastTone = tone;
  }
  return seq;
}

function renderTrack(def) {
  const rng = mulberry32(def.seed);
  const beat = 60 / def.bpm;
  const barLen = beat * 4;
  const six = beat / 4;
  const total = BARS * barLen + 0.6;
  const N = Math.ceil(total * SR);
  const L = new Float32Array(N);
  const R = new Float32Array(N);
  const leadSeq = makeLeadSeq(rng, def.chords);

  for (let bar = 0; bar < BARS; bar++) {
    const tBar = bar * barLen;
    const chord = def.chords[Math.floor(bar / 2) % def.chords.length];
    const sec = bar < 4 ? 'intro' : bar < 8 ? 'build' : bar < 20 ? 'main' : 'outro';
    const energy = sec === 'intro' ? 0.5 : sec === 'build' ? 0.82 : sec === 'main' ? 1 : 0.72;

    // ── 铺底 Pad（每 2 小节）
    if (bar % 2 === 0) {
      const notes = chord.tones.slice(0, 4).map((t) => chord.root + 12 + t);
      addPad(L, R, tBar, barLen * 2 - 0.05, notes, def.padGain * (sec === 'main' ? 0.72 : 1.12), { cutoff: def.padCut, attack: sec === 'intro' ? 1.3 : 0.8, release: 1.4 });
    }

    // ── 鼓组
    for (let b = 0; b < 4; b++) {
      const tb = tBar + b * beat;
      if (def.kick === 'four' || def.kick === 'soft4') {
        if (sec === 'intro') { if (bar >= 2 && b % 2 === 0) addKick(L, R, tb, def.kickGain * 0.55); }
        else if (sec === 'build') { if (b === 0 || b === 2) addKick(L, R, tb, def.kickGain * 0.86); }
        else if (sec === 'main') addKick(L, R, tb, def.kickGain * (def.kick === 'soft4' ? 0.9 : 1));
        else if (b === 0 || b === 2) addKick(L, R, tb, def.kickGain * 0.8);
      }
      if ((b === 1 || b === 3) && (sec === 'main' || (sec === 'build' && bar >= 6))) {
        addSnare(L, R, tb, def.snare * (sec === 'main' ? 1 : 0.62), { tone: def.snareTone });
        if (sec === 'main' && rng() < 0.35) addSnare(L, R, tb + six, def.snare * 0.32, { tone: def.snareTone + 40, dur: 0.12, decay: 30 });
      }
    }
    if (sec === 'build' && bar === 7) {
      // 进入主歌前的军鼓滚奏
      for (let s = 8; s < 16; s++) addSnare(L, R, tBar + s * six, 0.24 + (s - 8) * 0.07, { tone: def.snareTone, dur: 0.1, decay: 36 });
    }

    // ── 踩镲
    for (let s = 0; s < 16; s++) {
      const ts = tBar + s * six;
      const step = s % 2 === 1 ? six * def.swing : 0;
      if (def.hat === 'sixteenth' && sec === 'main') {
        const acc = s % 4 === 2;
        addHat(L, R, ts + step, def.hatGain * (acc ? 0.62 : 0.28), acc ? 0.05 : 0.024, s % 2 ? 0.2 : -0.12);
      } else if (sec === 'main' || sec === 'build') {
        if (s % 4 === 2) addHat(L, R, ts, def.hatGain * (sec === 'main' ? 0.52 : 0.36), s % 8 === 6 ? 0.085 : 0.036, 0.14);
        else if (s % 4 === 0 && sec === 'main' && def.hat === 'sixteenth') addHat(L, R, ts, def.hatGain * 0.2, 0.02, -0.2);
      } else if (sec === 'intro' && s % 8 === 4) {
        addHat(L, R, ts, def.hatGain * 0.26, 0.03, 0.16);
      }
    }

    // ── 贝斯
    const rootF = mtof(chord.root + 12 * def.bassOct);
    // 在不同和弦段落里让贝斯跟着根音走 4 小节，最后 2 小节偶尔上行五度
    const fifthJump = (Math.floor(bar / 2) % 4 === 3) && bar % 2 === 1;
    const bRoot = fifthJump ? mtof(chord.root + 12 * def.bassOct + 7) : rootF;
    if (sec === 'build') {
      for (let s = 0; s < 16; s += 2) addBass(L, R, tBar + s * six, six * 1.5, bRoot, def.bassGain * 0.7, { cutoff: def.bassCut, sawMix: def.bassSaw });
    } else if (sec === 'main') {
      for (let s = 0; s < 16; s++) {
        if (def.bass === 'drive16') {
          addBass(L, R, tBar + s * six, six * 0.82, bRoot, def.bassGain * (s % 4 === 0 ? 1 : 0.8), { cutoff: def.bassCut, sawMix: def.bassSaw });
        } else if (def.bass === 'octave16') {
          const oct = s % 4 === 2 ? 12 : (s % 8 === 7 ? 7 : 0);
          addBass(L, R, tBar + s * six, six * 0.85, mtof(chord.root + 12 * def.bassOct + oct), def.bassGain * (s % 4 === 0 ? 1 : 0.82), { cutoff: def.bassCut, sawMix: def.bassSaw });
        } else { // pulse8：八分音符脉冲 + 切分
          if (s % 2 === 0 || s === 7 || s === 11) {
            addBass(L, R, tBar + s * six, six * (s % 2 === 0 ? 1.7 : 0.9), s === 11 && bar % 4 === 3 ? mtof(chord.root + 12 * def.bassOct + 12) : bRoot, def.bassGain * (s % 2 === 0 ? 0.95 : 0.6), { cutoff: def.bassCut, sawMix: def.bassSaw });
          }
        }
      }
    } else if (sec === 'outro') {
      addBass(L, R, tBar, barLen * 0.48, bRoot, def.bassGain * 0.6, { cutoff: def.bassCut * 0.8, sawMix: def.bassSaw });
      addBass(L, R, tBar + barLen * 0.5, barLen * 0.44, bRoot, def.bassGain * 0.5, { cutoff: def.bassCut * 0.7, sawMix: def.bassSaw });
    }

    // ── 琶音
    for (let s = 0; s < 16; s++) {
      let play = false, gainMul = 1;
      if (sec === 'main') { play = true; gainMul = 1; }
      else if (sec === 'build') { play = s % 2 === 0; gainMul = 0.8; }
      else if (sec === 'intro') { play = s % 4 === 0; gainMul = 0.7; }
      else { play = s % 2 === 0 && (bar % 2 === 0); gainMul = 0.62; }
      if (!play) continue;
      const patIdx = def.arp[s % def.arp.length];
      if (patIdx === null || patIdx === undefined) continue;
      const tone = chord.tones[patIdx % chord.tones.length];
      const oct = def.arpOct + (Math.floor(patIdx / chord.tones.length) * 12);
      const freq = mtof(chord.root + oct + tone);
      const ts = tBar + s * six + (s % 2 === 1 ? six * def.swing : 0);
      const g = def.arpGain * gainMul * energy * (s % 4 === 0 ? 1.0 : 0.78);
      addPluck(L, R, ts, freq, g, { wave: def.arpWave, pan: s % 2 ? 0.28 : -0.28, decay: def.arpDecay, dur: 0.26 });
      if (def.arpEcho) {
        addPluck(L, R, ts + beat * 0.75, freq, g * def.arpEcho, { wave: def.arpWave, pan: s % 2 ? -0.36 : 0.36, decay: def.arpDecay * 0.85, dur: 0.24 });
        addPluck(L, R, ts + beat * 1.5, freq, g * def.arpEcho * def.arpEcho, { wave: def.arpWave, pan: s % 2 ? 0.4 : -0.4, decay: def.arpDecay * 0.75, dur: 0.22 });
      }
    }

    // ── 主旋律（仅在主歌段）
    if (sec === 'main') {
      for (let s = 0; s < 8; s++) {
        const step = ((bar - 8) % 4) * 8 + s;
        const note = leadSeq[step % 32];
        if (!note) continue;
        const tone = chord.tones[note.tone % chord.tones.length];
        const oct = 24 + note.oct * 12 + (bar >= 16 ? 12 : 0);
        const freq = mtof(chord.root + oct + tone);
        const ts = tBar + s * beat * 0.5 + (s % 2 === 1 ? six * def.swing : 0);
        const g = def.leadGain * 0.9;
        addPluck(L, R, ts, freq, g, { wave: def.lead, pan: 0.04, decay: 5.2, dur: 0.42 });
        addPluck(L, R, ts + beat * 0.75, freq, g * 0.38, { wave: def.lead, pan: -0.3, decay: 6.0, dur: 0.34 });
        addPluck(L, R, ts + beat * 1.5, freq, g * 0.2, { wave: def.lead, pan: 0.34, decay: 6.6, dur: 0.3 });
      }
    }

    // ── 上行噪声（段落过渡）
    if (bar === 7 || bar === 19) addRiser(L, R, tBar, barLen, 0.75);
    if (sec === 'main' && bar % 4 === 0) addRiser(L, R, tBar + barLen * 0.72, barLen * 0.28, 0.28);
  }

  // 返回主歌前的一点点留白提升呼吸感：在最后 1.2 秒渐弱
  const fadeN = Math.floor(0.006 * SR);
  for (let i = 0; i < fadeN; i++) {
    const k = i / fadeN;
    L[i] *= k; R[i] *= k;
    L[N - 1 - i] *= k; R[N - 1 - i] *= k;
  }

  // 母带处理：轻微高通（去直流）+ 软限幅 + 归一化
  let peak = 0;
  for (let i = 0; i < N; i++) {
    const l = Math.tanh(L[i] * 0.9), r = Math.tanh(R[i] * 0.9);
    L[i] = l; R[i] = r;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
  }
  const norm = peak > 1e-6 ? 0.92 / peak : 1;
  for (let i = 0; i < N; i++) { L[i] *= norm; R[i] *= norm; }

  const duration = N / SR;
  // 波形包络（160 段）
  const buckets = 160;
  const wave = new Array(buckets).fill(0);
  const stepB = Math.floor(N / buckets);
  for (let b = 0; b < buckets; b++) {
    let pk = 0;
    const s0 = b * stepB, s1 = Math.min(N, s0 + stepB);
    const stride = Math.max(1, Math.floor((s1 - s0) / 300));
    for (let i = s0; i < s1; i += stride) {
      const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      if (a > pk) pk = a;
    }
    wave[b] = Math.round(clamp(pk * 100 * 1.08, 4, 100));
  }
  return { L, R, duration, wave };
}

function encodeWav(L, R) {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 4, 40);
  let o = 44;
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, L[i]));
    const r = Math.max(-1, Math.min(1, R[i]));
    buf.writeInt16LE(Math.round(l * 32767), o);
    buf.writeInt16LE(Math.round(r * 32767), o + 2);
    o += 4;
  }
  return buf;
}

// ───────────────────────── 主流程 ─────────────────────────
const manifest = [];
const t0 = Date.now();
for (const def of TRACKS) {
  const start = Date.now();
  const { L, R, duration, wave } = renderTrack(def);
  const wav = encodeWav(L, R);
  const outFile = path.join(OUT_DIR, def.file);
  fs.writeFileSync(outFile, wav);
  const entry = {
    id: def.id,
    file: def.file,
    title: def.title,
    en: def.en,
    artist: 'PRISM RUSH · 音频实验室',
    album: '棱镜狂潮 · 原创原声',
    bpm: def.bpm,
    duration: Math.round(duration * 100) / 100,
    format: 'wav',
    size: wav.length,
    offsetBeats: 0,
    scene: def.scene,
    desc: def.desc,
    wave,
  };
  manifest.push(entry);
  console.log(`♪ ${def.title} (${def.en})  ${def.bpm} BPM  ${duration.toFixed(1)}s  ${(wav.length / 1048576).toFixed(2)} MB  [${Date.now() - start}ms]`);
}

fs.writeFileSync(
  path.join(OUT_DIR, 'manifest.json'),
  JSON.stringify({ version: 1, sampleRate: SR, generatedAt: new Date().toISOString(), songs: manifest }, null, 2),
);
console.log(`\n✓ 已生成 ${manifest.length} 首演示曲 → ${OUT_DIR}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);