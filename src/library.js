// 曲库数据层：统一内置曲目 / Rust 桌面后端 / 纯网页 IndexedDB 三种来源
// 数据模型：{ id, title, artist, album, duration, format, size, bpm, offsetBeats,
//             source: 'builtin'|'user', url, favorite, wave: number[], scene?, file? }

export const SUPPORTED_EXTS = [
  'mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'webm', 'weba', 'wma', 'aif', 'aiff', 'mp4',
];
export const ACCEPT_ATTR = '.mp3,.wav,.ogg,.oga,.flac,.m4a,.aac,.opus,.webm,.wma,.aif,.aiff,audio/*';

const IDB_NAME = 'prism-rush-library';
const IDB_STORE = 'songs';

function uid() {
  return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function extOf(name = '') {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}

export function clampBpm(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 120;
  return Math.round(Math.max(50, Math.min(220, n)) * 10) / 10;
}

export function fakeWave(seed, n = 96) {
  let h = 2166136261 >>> 0;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    const env = 0.45 + 0.55 * Math.abs(Math.sin((i / n) * Math.PI * 2));
    out[i] = Math.round((15 + ((h % 1000) / 1000) * 70) * env);
  }
  return out;
}

export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function baseName(fileName = '') {
  const noExt = fileName.replace(/\.[^.]+$/, '');
  const parts = noExt.split(/\s+-\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { artist: '', title: noExt.trim() || '未命名曲目' };
}

// ───────────────────────── IndexedDB 封装 ─────────────────────────
function idbOpen() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB 不可用')); return; }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
}

async function idbTx(mode, fn) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, mode);
    const store = tx.objectStore(IDB_STORE);
    let result;
    try { result = fn(store); } catch (e) { reject(e); db.close(); return; }
    tx.oncomplete = () => { db.close(); resolve(result && result.result !== undefined ? result.result : result); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB 事务失败')); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB 事务中止')); };
  });
}

// ───────────────────────── 浏览器端音频分析（兜底） ─────────────────────────
/**
 * 解码音频并估算 BPM、时长与 160 段波形包络。
 * 解码失败时抛出异常，由调用方回退到默认值。
 */
export async function analyzeAudioBlob(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('WebAudio 不可用');
  const ctx = new AC();
  try {
    const buf = await blob.arrayBuffer();
    const audio = await new Promise((resolve, reject) => {
      let done = false;
      const ok = (b) => { if (!done) { done = true; resolve(b); } };
      const bad = (e) => { if (!done) { done = true; reject(e || new Error('decode failed')); } };
      try {
        const p = ctx.decodeAudioData(buf.slice(0), ok, bad);
        if (p && p.then) p.then(ok, bad);
      } catch (e) { bad(e); }
    });
    const duration = audio.duration;
    const sr = audio.sampleRate;
    const ch0 = audio.getChannelData(0);
    const ch1 = audio.numberOfChannels > 1 ? audio.getChannelData(1) : null;
    const len = ch0.length;

    // 波形：160 段峰值
    const buckets = 160;
    const wave = new Array(buckets).fill(0);
    const step = Math.max(1, Math.floor(len / buckets));
    for (let b = 0; b < buckets; b++) {
      const s = b * step, e = Math.min(len, s + step);
      let peak = 0;
      const stride = Math.max(1, Math.floor((e - s) / 400));
      for (let i = s; i < e; i += stride) {
        const v = Math.abs(ch0[i]) + (ch1 ? Math.abs(ch1[i]) : 0);
        if (v > peak) peak = v;
      }
      wave[b] = Math.min(100, Math.round(peak * 55 + 4));
    }

    // BPM：能量包络 + 自相关
    const hop = 1024;
    const maxSec = Math.min(duration, 75);
    const frames = Math.max(8, Math.floor(Math.min(len, maxSec * sr) / hop));
    const flux = new Float32Array(frames);
    let prev = 0;
    for (let i = 0; i < frames; i++) {
      const s = i * hop, e = Math.min(len, s + hop);
      let sum = 0;
      const stride = Math.max(1, Math.floor((e - s) / 256));
      let n = 0;
      for (let j = s; j < e; j += stride) {
        const m = ch1 ? (ch0[j] + ch1[j]) * 0.5 : ch0[j];
        sum += m * m; n++;
      }
      const rms = Math.sqrt(sum / Math.max(1, n));
      const d = rms - prev;
      flux[i] = d > 0 ? d : 0;
      prev = rms;
    }
    // 去均值
    let mean = 0;
    for (let i = 0; i < frames; i++) mean += flux[i];
    mean /= frames;
    for (let i = 0; i < frames; i++) flux[i] = Math.max(0, flux[i] - mean * 0.6);

    const fps = sr / hop;
    const minLag = Math.max(2, Math.floor((fps * 60) / 190));
    const maxLag = Math.min(frames - 2, Math.ceil((fps * 60) / 65));
    let bestLag = -1, bestScore = -1;
    const scores = new Float32Array(maxLag + 2);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0, e1 = 0;
      const n = frames - lag;
      for (let i = 0; i < n; i++) { s += flux[i] * flux[i + lag]; e1 += flux[i] * flux[i]; }
      const norm = s / (Math.sqrt(e1 * e1 + 1e-9) + 1e-9) * Math.sqrt(n);
      // 偏好 100~150 附近
      const bpmGuess = (fps * 60) / lag;
      const pref = 1 - Math.min(0.35, Math.abs(bpmGuess - 125) / 300);
      const sc = norm * pref;
      scores[lag] = sc;
      if (sc > bestScore) { bestScore = sc; bestLag = lag; }
    }
    let bpm = 120;
    if (bestLag > 0 && frames > 16) {
      // 抛物线插值细化
      let lag = bestLag;
      const a = scores[lag - 1] ?? 0, b = scores[lag], c = scores[lag + 1] ?? 0;
      const denom = (a - 2 * b + c);
      if (Math.abs(denom) > 1e-9) lag += 0.5 * (a - c) / denom;
      bpm = (fps * 60) / lag;
      while (bpm < 85) bpm *= 2;
      while (bpm > 180) bpm /= 2;
      if (!Number.isFinite(bpm)) bpm = 120;
    }
    return { duration, bpm: clampBpm(bpm), wave };
  } finally {
    try { await ctx.close(); } catch { /* noop */ }
  }
}

// ───────────────────────── 曲库类 ─────────────────────────
export class SongLibrary extends EventTarget {
  constructor() {
    super();
    this.mode = 'web';           // 'desktop' | 'web'
    this.base = (() => {
      try {
        const b = new URL(import.meta.env.BASE_URL || './', document.baseURI);
        return b.href.endsWith('/') ? b.href : b.href + '/';
      } catch { return './'; }
    })();
    this.songs = [];
    this.builtin = [];
    this.previewUrls = new Map(); // web 模式 Blob → objectURL 缓存
    this.ready = false;
  }

  assetUrl(rel) {
    return new URL(rel, this.base).href;
  }

  async init() {
    await this.detectMode();
    await this.refresh();
    this.ready = true;
    return this.mode;
  }

  async detectMode() {
    // 1) 显式 query；2) 探测后端 /api/health
    const q = new URLSearchParams(location.search);
    const forceWeb = q.get('web') === '1';
    if (!forceWeb) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1800);
        const res = await fetch('api/health', { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(timer);
        if (res.ok) {
          const j = await res.json();
          if (j && j.ok) {
            this.mode = 'desktop';
            this.serverInfo = j;
            return;
          }
        }
      } catch { /* 纯静态网页：降级 IndexedDB */ }
    }
    this.mode = 'web';
    this.serverInfo = null;
  }

  async loadBuiltin() {
    try {
      const res = await fetch(this.assetUrl('music/manifest.json'), { cache: 'no-cache' });
      if (!res.ok) throw new Error('manifest not found');
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data.songs || []);
      this.builtin = list.map((s) => ({
        id: s.id || ('b_' + (s.file || '').replace(/\W+/g, '_')),
        title: s.title || '未命名曲目',
        artist: s.artist || 'PRISM RUSH',
        album: s.album || '棱镜狂潮 · 原创原声',
        duration: Number(s.duration) || 0,
        format: (s.format || extOf(s.file || '') || 'wav').toLowerCase(),
        size: Number(s.size) || 0,
        bpm: clampBpm(s.bpm || 120),
        offsetBeats: Number(s.offsetBeats) || 0,
        source: 'builtin',
        url: this.assetUrl('music/' + (s.file || '')),
        file: s.file || '',
        favorite: !!s.favorite,
        wave: Array.isArray(s.wave) && s.wave.length ? s.wave : fakeWave(s.id || s.file || 'x'),
        scene: s.scene || null,
        desc: s.desc || '',
      }));
    } catch (err) {
      console.warn('[library] 内置曲目清单加载失败', err);
      this.builtin = [];
    }
  }

  normalize(song) {
    const s = { ...song };
    s.title = s.title || '未命名曲目';
    s.artist = s.artist || '未知艺术家';
    s.album = s.album || '';
    s.format = (s.format || 'mp3').toLowerCase();
    s.bpm = clampBpm(s.bpm || 120);
    s.offsetBeats = Number(s.offsetBeats) || 0;
    s.duration = Number(s.duration) || 0;
    s.size = Number(s.size) || 0;
    s.favorite = !!s.favorite;
    if (!Array.isArray(s.wave) || !s.wave.length) s.wave = fakeWave(s.id || s.title);
    if (s.source === 'builtin') {
      s.url = this.assetUrl('music/' + (s.file || ''));
    } else if (this.mode === 'desktop') {
      s.url = `api/songs/${encodeURIComponent(s.id)}/audio`;
    } else {
      s.url = this.previewUrls.get(s.id) || '';
    }
    return s;
  }

  async refresh() {
    await this.loadBuiltin();
    let userSongs = [];
    if (this.mode === 'desktop') {
      try {
        const res = await fetch('api/songs', { cache: 'no-store' });
        if (res.ok) {
          const j = await res.json();
          const list = Array.isArray(j) ? j : (j.songs || []);
          userSongs = list.filter((x) => x.source !== 'builtin').map((x) => this.normalize({ ...x, source: 'user' }));
        }
      } catch (err) {
        console.warn('[library] 读取后端曲库失败', err);
      }
    } else {
      try {
        const rows = await idbTx('readonly', (store) => store.getAll());
        for (const row of rows || []) {
          if (!row || !row.id) continue;
          const url = row.blob ? URL.createObjectURL(row.blob) : '';
          if (url) this.previewUrls.set(row.id, url);
          userSongs.push(this.normalize({ ...row, blob: undefined, source: 'user', url }));
        }
      } catch (err) {
        console.warn('[library] 读取 IndexedDB 曲库失败', err);
      }
    }
    userSongs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    this.songs = [...this.builtin, ...userSongs];
    this.emit();
    return this.songs;
  }

  emit() {
    this.dispatchEvent(new CustomEvent('change', { detail: { songs: this.songs } }));
  }

  get(id) {
    return this.songs.find((s) => s.id === id) || null;
  }

  // ───────── 导入 ─────────
  filterAudioFiles(fileList) {
    const ok = [], rejected = [];
    for (const f of fileList) {
      const ext = extOf(f.name);
      if (f.type && f.type.startsWith('audio/')) ok.push(f);
      else if (SUPPORTED_EXTS.includes(ext)) ok.push(f);
      else rejected.push(f.name);
    }
    return { ok, rejected };
  }

  /** 导入一批 File（桌面模式上传后端；网页模式本地分析 + IndexedDB） */
  async importFiles(fileList, onProgress = () => {}) {
    const { ok, rejected } = this.filterAudioFiles(fileList);
    const report = { added: [], failed: [], rejected };
    if (!ok.length) {
      report.failed.push(...rejected.map((n) => `${n}：不支持的格式`));
      return report;
    }
    let done = 0;
    if (this.mode === 'desktop') {
      try {
        const fd = new FormData();
        for (const f of ok) fd.append('files', f, f.name);
        onProgress(0, ok.length, '正在上传并分析…');
        const res = await fetch('api/songs/import', { method: 'POST', body: fd });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
        report.added = (j.songs || []).map((s) => this.normalize({ ...s, source: 'user' }));
        for (const e of j.errors || []) report.failed.push(typeof e === 'string' ? e : `${e.name || e.file || '文件'}：${e.error || e.reason || '解析失败'}`);
      } catch (err) {
        report.failed.push(`上传失败：${err.message || err}`);
      }
      await this.refresh();
      return report;
    }
    // 网页模式
    for (const f of ok) {
      onProgress(done, ok.length, `正在分析 ${f.name}`);
      try {
        const { title, artist } = baseName(f.name);
        let info = null;
        let bpm = null, wave = null, duration = 0;
        try {
          info = await analyzeAudioBlob(f);
          bpm = info.bpm; wave = info.wave; duration = info.duration;
        } catch (err) {
          console.warn('[library] 浏览器端解码失败', f.name, err);
        }
        const rec = {
          id: uid(),
          title,
          artist: artist || '本地曲目',
          album: '',
          duration: duration || 0,
          format: extOf(f.name) || 'audio',
          size: f.size || 0,
          bpm: bpm || 120,
          offsetBeats: 0,
          source: 'user',
          favorite: false,
          wave: wave || fakeWave(f.name),
          blob: f,
          createdAt: Date.now(),
          analyzed: !!info,
        };
        await idbTx('readwrite', (store) => store.put(rec));
        const url = URL.createObjectURL(f);
        this.previewUrls.set(rec.id, url);
        report.added.push(this.normalize({ ...rec, blob: undefined, url }));
      } catch (err) {
        report.failed.push(`${f.name}：${err.message || err}`);
      }
      done++;
      onProgress(done, ok.length, '');
    }
    await this.refresh();
    return report;
  }

  /** 桌面模式：让后端扫描本地文件夹 */
  async scanFolder(path) {
    if (this.mode !== 'desktop') throw new Error('仅桌面版支持按路径扫描');
    const res = await fetch('api/songs/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
    await this.refresh();
    return j;
  }

  // ───────── 修改 / 删除 ─────────
  async update(id, patch) {
    const cur = this.get(id);
    if (!cur) throw new Error('曲目不存在');
    if (cur.source === 'builtin') {
      // 内置曲目：仅本地会话内生效（不写盘）
      Object.assign(cur, patch);
      if (patch.bpm !== undefined) cur.bpm = clampBpm(patch.bpm);
      this.emit();
      return cur;
    }
    if (this.mode === 'desktop') {
      const res = await fetch(`api/songs/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      const updated = this.normalize({ ...cur, ...(j.song || j), source: 'user' });
      const i = this.songs.findIndex((s) => s.id === id);
      if (i >= 0) this.songs[i] = updated;
      this.emit();
      return updated;
    }
    // 网页模式 IndexedDB
    const db = await idbOpen();
    const row = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!row) { db.close(); throw new Error('曲目不存在'); }
    const next = { ...row, ...patch };
    if (patch.bpm !== undefined) next.bpm = clampBpm(patch.bpm);
    await idbTx('readwrite', (store) => store.put(next));
    db.close();
    const i = this.songs.findIndex((s) => s.id === id);
    if (i >= 0) this.songs[i] = this.normalize({ ...next, blob: undefined, source: 'user', url: this.previewUrls.get(id) || '' });
    this.emit();
    return this.songs[i];
  }

  async remove(id) {
    const cur = this.get(id);
    if (!cur) throw new Error('曲目不存在');
    if (cur.source === 'builtin') throw new Error('内置曲目不可删除');
    if (this.mode === 'desktop') {
      const res = await fetch(`api/songs/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }
    } else {
      await idbTx('readwrite', (store) => store.delete(id));
      const u = this.previewUrls.get(id);
      if (u) { URL.revokeObjectURL(u); this.previewUrls.delete(id); }
    }
    this.songs = this.songs.filter((s) => s.id !== id);
    this.emit();
  }
}