// 音乐播放、节拍时钟、频谱分析与全程序化合成音效
export class AudioEngine {
  constructor(settings = {}) {
    this.musicVolume = settings.music ?? 0.82;
    this.sfxVolume = settings.sfx ?? 0.62;
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.loop = true;
    this.audio.crossOrigin = 'anonymous';
    this.audio.volume = 1;
    this.ctx = null;
    this.source = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.master = null;
    this.analyser = null;
    this.freq = null;
    this.noiseBuf = null;
    this.bpm = 120;
    this.offsetBeats = 0;
    this.ready = false;
    this.trackDuration = 0;
    this._lastSfx = new Map();
    this._energy = { low: 0, mid: 0, high: 0, energy: 0 };
    this._fallbackStart = 0;
    this._analyserData = null;
    this.audio.addEventListener('loadedmetadata', () => {
      this.trackDuration = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
    });
  }

  ensure() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.source = this.ctx.createMediaElementSource(this.audio);
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.master = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
      this.musicGain.gain.value = this.musicVolume;
      this.sfxGain.gain.value = this.sfxVolume;
      this.master.gain.value = 0.92;
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.78;
      this.source.connect(this.musicGain);
      this.musicGain.connect(this.analyser);
      this.analyser.connect(this.master);
      this.sfxGain.connect(this.master);
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
      this._analyserData = new Uint8Array(this.analyser.frequencyBinCount);
      // 1 秒白噪声，用于爆炸与冲刺等音效
      const len = Math.floor(this.ctx.sampleRate * 1.0);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (err) {
      console.warn('[audio] WebAudio 初始化失败', err);
      this.ctx = null;
    }
    return this.ctx;
  }

  setVolumes({ music, sfx }) {
    if (typeof music === 'number') {
      this.musicVolume = Math.max(0, Math.min(1, music));
      if (this.musicGain) this.musicGain.gain.value = this.musicVolume;
    }
    if (typeof sfx === 'number') {
      this.sfxVolume = Math.max(0, Math.min(1, sfx));
      if (this.sfxGain) this.sfxGain.gain.value = this.sfxVolume;
    }
  }

  async load(url, { bpm = 120, offsetBeats = 0, loop = true } = {}) {
    this.bpm = Number.isFinite(bpm) && bpm > 30 ? bpm : 120;
    this.offsetBeats = Number.isFinite(offsetBeats) ? offsetBeats : 0;
    this.audio.loop = loop;
    this.trackDuration = 0;
    this.ready = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (ok, err) => {
        if (settled) return;
        settled = true;
        this.audio.removeEventListener('loadedmetadata', onMeta);
        this.audio.removeEventListener('canplay', onCanPlay);
        this.audio.removeEventListener('error', onErr);
        clearTimeout(timer);
        if (ok) resolve(this.trackDuration); else reject(err || new Error('音频加载失败'));
      };
      const onMeta = () => {
        this.trackDuration = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
        done(true);
      };
      const onCanPlay = () => {
        if (this.audio.readyState >= 1) {
          this.trackDuration = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
          done(true);
        }
      };
      const onErr = () => done(false, new Error('浏览器无法解码该音频格式'));
      const timer = setTimeout(() => done(false, new Error('音频加载超时')), 12000);
      this.audio.addEventListener('loadedmetadata', onMeta);
      this.audio.addEventListener('canplay', onCanPlay);
      this.audio.addEventListener('error', onErr);
      try { this.audio.pause(); } catch { /* noop */ }
      this.audio.src = url;
      this.audio.currentTime = 0;
      this.audio.load();
    });
  }

  async play() {
    const ctx = this.ensure();
    if (ctx && ctx.state === 'suspended') {
      try { await ctx.resume(); } catch { /* noop */ }
    }
    this._fallbackStart = performance.now();
    await this.audio.play();
  }

  pause() {
    try { this.audio.pause(); } catch { /* noop */ }
  }

  async resume() {
    const ctx = this.ensure();
    if (ctx && ctx.state === 'suspended') {
      try { await ctx.resume(); } catch { /* noop */ }
    }
    await this.audio.play();
  }

  stop() {
    try {
      this.audio.pause();
      this.audio.currentTime = 0;
    } catch { /* noop */ }
  }

  seek(t) {
    try { this.audio.currentTime = Math.max(0, Math.min(t, this.trackDuration || t)); } catch { /* noop */ }
  }

  get currentTime() {
    return this.audio.currentTime || 0;
  }

  get duration() {
    const d = this.trackDuration || this.audio.duration;
    return Number.isFinite(d) ? d : 0;
  }

  get paused() {
    return this.audio.paused;
  }

  get ended() {
    return this.audio.ended;
  }

  /** 节拍信息：beat 为连续拍数，phase 为拍内相位，pulse 为随拍衰减的脉冲 */
  beatInfo() {
    const bpm = this.bpm || 120;
    const beat = this.currentTime * (bpm / 60) + this.offsetBeats;
    const phase = ((beat % 1) + 1) % 1;
    const pulse = Math.exp(-phase * 5.2);
    const barPhase = ((beat % 4) + 4) % 4;
    return { beat, phase, pulse, barPhase, beatInBar: Math.floor(barPhase), bpm, beatDur: 60 / bpm };
  }

  /** 读取当前频谱能量（0..1） */
  readEnergy(dt) {
    const e = this._energy;
    if (this.analyser && this._analyserData && !this.audio.paused) {
      this.analyser.getByteFrequencyData(this._analyserData);
      const d = this._analyserData;
      let low = 0, mid = 0, high = 0;
      for (let i = 1; i <= 4; i++) low += d[i];
      for (let i = 5; i <= 22; i++) mid += d[i];
      for (let i = 23; i <= 70; i++) high += d[i];
      low = low / (4 * 255);
      mid = mid / (18 * 255);
      high = high / (48 * 255);
      const target = Math.min(1, low * 0.55 + mid * 0.3 + high * 0.15);
      const k = Math.min(1, dt * 18);
      e.low += (low - e.low) * k;
      e.mid += (mid - e.mid) * k;
      e.high += (high - e.high) * k;
      e.energy += (target * 1.55 - e.energy) * k;
    } else {
      const k = Math.min(1, dt * 8);
      e.low += (0 - e.low) * k; e.mid += (0 - e.mid) * k; e.high += (0 - e.high) * k; e.energy += (0 - e.energy) * k;
    }
    e.energy = Math.max(0, Math.min(1, e.energy));
    return e;
  }

  // ------------------------- 程序化音效 -------------------------
  _tone({ freq = 440, to = null, type = 'sine', dur = 0.12, gain = 0.05, when = 0, attack = 0.004, curve = 2 }) {
    if (!this.ctx || !this.sfxGain || this.ctx.state !== 'running') return;
    const t0 = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g); g.connect(this.sfxGain);
    osc.start(t0); osc.stop(t0 + dur + 0.03);
  }

  _noise({ dur = 0.2, gain = 0.06, type = 'lowpass', f0 = 1200, f1 = 200, q = 0.8, when = 0, attack = 0.004 }) {
    if (!this.ctx || !this.sfxGain || !this.noiseBuf || this.ctx.state !== 'running') return;
    const t0 = this.ctx.currentTime + when;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filt = this.ctx.createBiquadFilter();
    filt.type = type;
    filt.Q.value = q;
    filt.frequency.setValueAtTime(Math.max(30, f0), t0);
    filt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filt); filt.connect(g); g.connect(this.sfxGain);
    src.start(t0, Math.random() * 0.6); src.stop(t0 + dur + 0.04);
  }

  sfx(name, params = {}) {
    if (!this.ctx || !this.sfxGain || this.ctx.state !== 'running') return;
    if (this.sfxVolume <= 0.001) return;
    const now = performance.now();
    const gaps = {
      shoot_pulse: 45, shoot_spread: 80, shoot_lance: 80, hit: 34, graze: 60,
      pickup: 38, explode: 55, dash: 120, hurt: 150, ui: 35, enemy_shot: 70,
    };
    const gap = gaps[name] ?? 25;
    const last = this._lastSfx.get(name) || 0;
    if (now - last < gap) return;
    this._lastSfx.set(name, now);
    const detune = 0.94 + Math.random() * 0.12;
    switch (name) {
      case 'shoot_pulse':
        this._tone({ freq: 960 * detune, to: 300, type: 'triangle', dur: 0.075, gain: 0.035 });
        this._tone({ freq: 1920 * detune, to: 720, type: 'sine', dur: 0.045, gain: 0.018 });
        break;
      case 'shoot_spread':
        this._noise({ dur: 0.12, gain: 0.055, type: 'bandpass', f0: 1500, f1: 420, q: 1.1 });
        this._tone({ freq: 300 * detune, to: 110, type: 'sawtooth', dur: 0.12, gain: 0.035 });
        break;
      case 'shoot_lance':
        this._tone({ freq: 1800 * detune, to: 190, type: 'sawtooth', dur: 0.17, gain: 0.04 });
        this._tone({ freq: 3200 * detune, to: 420, type: 'sine', dur: 0.13, gain: 0.025 });
        break;
      case 'hit':
        this._tone({ freq: 720 * detune, to: 340, type: 'square', dur: 0.035, gain: 0.018 });
        break;
      case 'enemy_shot':
        this._tone({ freq: 300 * detune, to: 170, type: 'sine', dur: 0.09, gain: 0.020 });
        break;
      case 'explode':
        this._noise({ dur: 0.28, gain: 0.10, type: 'lowpass', f0: 2400, f1: 160 });
        this._tone({ freq: 150 * detune, to: 42, type: 'sine', dur: 0.25, gain: 0.09 });
        break;
      case 'big_explode':
        this._noise({ dur: 1.15, gain: 0.22, type: 'lowpass', f0: 3200, f1: 70 });
        this._tone({ freq: 110, to: 28, type: 'sine', dur: 0.95, gain: 0.20 });
        this._tone({ freq: 420, to: 60, type: 'sawtooth', dur: 0.6, gain: 0.06 });
        break;
      case 'boss_phase':
        this._tone({ freq: 70, to: 32, type: 'sine', dur: 0.8, gain: 0.18 });
        this._noise({ dur: 0.9, gain: 0.14, type: 'bandpass', f0: 200, f1: 2200, q: 2.0 });
        this._tone({ freq: 520, to: 1040, type: 'sawtooth', dur: 0.5, gain: 0.035 });
        break;
      case 'boss_warn':
        for (let i = 0; i < 4; i++) {
          const f = i % 2 === 0 ? 466 : 349;
          this._tone({ freq: f, type: 'square', dur: 0.24, gain: 0.045, when: i * 0.28, attack: 0.02 });
        }
        this._noise({ dur: 1.2, gain: 0.035, type: 'bandpass', f0: 300, f1: 1300, q: 2 });
        break;
      case 'dash':
        this._noise({ dur: 0.2, gain: 0.09, type: 'bandpass', f0: 500, f1: 3200, q: 1.4 });
        this._tone({ freq: 240, to: 880, type: 'sine', dur: 0.16, gain: 0.04 });
        break;
      case 'pickup':
        this._tone({ freq: 1175 * detune, type: 'sine', dur: 0.08, gain: 0.042 });
        this._tone({ freq: 1568 * detune, type: 'sine', dur: 0.10, gain: 0.032, when: 0.045 });
        break;
      case 'heal':
        [523, 659, 784, 1046].forEach((f, i) => this._tone({ freq: f, type: 'sine', dur: 0.22, gain: 0.05, when: i * 0.055 }));
        break;
      case 'graze':
        this._tone({ freq: 1760 * detune, to: 2200, type: 'sine', dur: 0.05, gain: 0.018 });
        break;
      case 'hurt':
        this._tone({ freq: 190, to: 48, type: 'sawtooth', dur: 0.34, gain: 0.16 });
        this._noise({ dur: 0.32, gain: 0.15, type: 'lowpass', f0: 2000, f1: 160 });
        break;
      case 'overdrive':
        [220, 277.2, 329.6, 440, 554.4, 659.3].forEach((f, i) => {
          this._tone({ freq: f, to: f * 1.5, type: 'sawtooth', dur: 0.55, gain: 0.035, when: i * 0.045 });
          this._tone({ freq: f, type: 'triangle', dur: 0.5, gain: 0.03, when: i * 0.045 });
        });
        this._noise({ dur: 0.7, gain: 0.08, type: 'bandpass', f0: 400, f1: 4800, q: 3 });
        break;
      case 'beam_charge':
        this._tone({ freq: 140, to: 920, type: 'sawtooth', dur: 0.85, gain: 0.045, attack: 0.08 });
        this._tone({ freq: 280, to: 1840, type: 'sine', dur: 0.85, gain: 0.035, attack: 0.08 });
        break;
      case 'ui':
        this._tone({ freq: 880, to: 1320, type: 'sine', dur: 0.06, gain: 0.035 });
        break;
      case 'select':
        this._tone({ freq: 660, to: 990, type: 'triangle', dur: 0.09, gain: 0.045 });
        this._tone({ freq: 1320, type: 'sine', dur: 0.12, gain: 0.028, when: 0.06 });
        break;
      case 'combo':
        this._tone({ freq: 1046, to: 1568, type: 'triangle', dur: 0.11, gain: 0.04 });
        this._tone({ freq: 1568, type: 'sine', dur: 0.18, gain: 0.03, when: 0.07 });
        break;
      default:
        this._tone({ freq: 660, type: 'sine', dur: 0.08, gain: 0.03 });
    }
  }
}