// PRISM RUSH · 棱镜狂潮 —— 主入口：菜单 / HUD / 曲库 / 设置 / 手柄导航 / 主循环
import { PrismGame } from './game/game.js';
import { Input } from './game/input.js';
import { SCENES, DIFFICULTIES, WEAPONS } from './game/scenes.js';
import { SongLibrary, fmtTime, clampBpm } from './library.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ══════════════════════ 设置 ══════════════════════
const SETTINGS_KEY = 'prism-rush-settings';
const DEFAULT_SETTINGS = { music: 82, sfx: 62, light: 100, quality: 'high', rumble: 1, uiSfx: 1 };
let settings = { ...DEFAULT_SETTINGS };
try {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (raw) settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
} catch { /* ignore */ }
settings.light = clamp(Math.round(Number(settings.light) || 100), 40, 160);
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}

// ══════════════════════ 应用状态 ══════════════════════
const query = new URLSearchParams(location.search);
// 单窗口内嵌模式：CPUI「音乐中枢」用内嵌 WebView2 视图打开游戏（?embed=1），
// 此时页面显示「返回音乐中枢」按钮，并通过 chrome.webview.postMessage 通知宿主隐藏游戏视图——
// 游戏与音乐中枢始终位于同一个 CPUI 窗口内，不会另开独立窗口。
const EMBEDDED = query.get('embed') === '1'
  && !!(window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function');
if (EMBEDDED) document.body.classList.add('embedded');
const app = {
  inGame: false,
  modal: null,          // null | 'library' | 'settings' | 'help' | 'prompt' | 'confirm'
  overlay: null,        // null | 'pause' | 'result'
  sceneIndex: 0,
  difficulty: 'normal',
  mode: 'tour',
  selectedSongId: null,
  libDetailId: null,
  libSearch: '',
  themeScene: -1,
  importing: false,
  previewId: null,
  previewAudio: null,
  promptCb: null,
  confirmCb: null,
  dialogParent: null,
  resultShownAt: 0,
  godMode: query.get('god') === '1',
};

const input = new Input();
const canvas = $('game-canvas');
input.attachCanvas(canvas);
input.rumbleEnabled = !!settings.rumble;

const library = new SongLibrary();
let game = null;

// ══════════════════════ 工具：Toast / 主题 ══════════════════════
function toast(msg, type = '', ms = 2600) {
  const host = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  host.appendChild(el);
  while (host.children.length > 4) host.firstChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 340); }, ms);
}

function applySceneTheme(idx) {
  const sc = SCENES[clamp(idx, 0, SCENES.length - 1)];
  const root = document.documentElement.style;
  root.setProperty('--c1', sc.colors.primary);
  root.setProperty('--c2', sc.colors.secondary);
  root.setProperty('--c3', sc.colors.accent);
  root.setProperty('--gold', sc.colors.gold);
  root.setProperty('--heal', sc.colors.heal);
  app.themeScene = idx;
}

function uiSound(name = 'ui') {
  if (!settings.uiSfx) return;
  try { game?.audio.sfx(name); } catch { /* noop */ }
}

// ══════════════════════ 菜单：场景 / 难度 / 曲目 ══════════════════════
function buildSceneStrip() {
  const host = $('scene-strip');
  host.innerHTML = '';
  SCENES.forEach((sc, i) => {
    const b = document.createElement('button');
    b.className = 'scene-card';
    b.dataset.nav = '';
    b.dataset.scene = String(i);
    b.style.setProperty('--sc-css', sc.css);
    b.style.setProperty('--sc-c1', sc.colors.primary);
    b.innerHTML = `<span class="sc-stage">${esc(sc.stage)}</span><span class="sc-name">${esc(sc.name)}</span><span class="sc-en">${esc(sc.en)}</span>`;
    b.addEventListener('click', () => selectScene(i));
    host.appendChild(b);
  });
  refreshSceneStrip();
}

function refreshSceneStrip() {
  document.querySelectorAll('.scene-card').forEach((el, i) => el.classList.toggle('on', i === app.sceneIndex));
  applySceneTheme(app.sceneIndex);
  if (game) game.setAttract(app.sceneIndex);
  refreshSelectedSongInfo();
}

function selectScene(i) {
  if (app.sceneIndex === i) return;
  app.sceneIndex = i;
  uiSound();
  refreshSceneStrip();
}

function buildDiffStrip() {
  const host = $('diff-strip');
  host.innerHTML = '';
  DIFFICULTIES.forEach((d) => {
    const b = document.createElement('button');
    b.className = 'diff-btn';
    b.dataset.nav = '';
    b.dataset.diff = d.id;
    b.innerHTML = `<span>${esc(d.name)}</span><small>${esc(d.en)}</small>`;
    b.title = d.desc;
    b.addEventListener('click', () => selectDifficulty(d.id));
    host.appendChild(b);
  });
  refreshDiffStrip();
}

function refreshDiffStrip() {
  document.querySelectorAll('.diff-btn').forEach((el) => el.classList.toggle('on', el.dataset.diff === app.difficulty));
  refreshSelectedSongInfo();
}

function selectDifficulty(id) {
  if (app.difficulty === id) return;
  app.difficulty = id;
  try { localStorage.setItem('prism-difficulty', id); } catch { /* ignore */ }
  uiSound();
  refreshDiffStrip();
}

function selectedSong() {
  return library.get(app.selectedSongId) || library.songs[0] || null;
}

function selectSong(id, { silent = false } = {}) {
  const s = library.get(id);
  if (!s) return;
  app.selectedSongId = s.id;
  try { localStorage.setItem('prism-last-song', s.id); } catch { /* ignore */ }
  if (!silent) uiSound();
  refreshSelectedSongInfo();
  refreshMenuLibrary();
  if (app.modal === 'library') renderLibrary();
}

function songSourceLabel(s) {
  if (s.source === 'builtin') return '内置原创';
  return library.mode === 'desktop' ? '本机曲库' : '浏览器曲库';
}

function songDiffText(s) {
  const sc = SCENES[app.sceneIndex];
  const d = DIFFICULTIES.find((x) => x.id === app.difficulty) || DIFFICULTIES[1];
  const best = Math.round(sc.boss.hp * d.hp);
  const bd = (60 / (s.bpm || 120)).toFixed(2);
  return `将挑战「${sc.boss.name}」· ${d.name}难度 · 首领生命 ${best.toLocaleString('en-US')} · 每拍 ${bd}s · ${s.desc || '节拍将驱动整个战场'}`;
}

function refreshSelectedSongInfo() {
  const s = selectedSong();
  if (!s) {
    $('menu-song-title').textContent = '暂无曲目';
    $('menu-song-artist').textContent = '请打开曲库导入歌曲';
    $('menu-song-wave').innerHTML = '';
    return;
  }
  $('menu-song-title').textContent = s.title;
  $('menu-song-artist').textContent = `${s.artist}${s.album ? ' · ' + s.album : ''}`;
  $('menu-song-bpm').textContent = Math.round(s.bpm);
  $('menu-song-dur').textContent = fmtTime(s.duration);
  $('menu-song-fmt').textContent = (s.format || '—').toUpperCase();
  $('menu-song-src').textContent = s.source === 'builtin' ? '内置' : '用户';
  $('menu-song-diff').textContent = songDiffText(s);
  // 波形柱
  const wave = s.wave || [];
  const bars = 44;
  let html = '';
  for (let i = 0; i < bars; i++) {
    const v = wave.length ? wave[Math.floor((i / bars) * wave.length)] : 30;
    html += `<i style="height:${clamp(v, 6, 100)}%"></i>`;
  }
  $('menu-song-wave').innerHTML = html;
}

function refreshMenuLibrary() {
  const host = $('menu-lib-list');
  const list = library.songs;
  $('menu-lib-count').textContent = `${list.length} 首`;
  if (!list.length) {
    host.innerHTML = '<div class="mc-item"><span class="mc-name">暂无曲目 — 点击打开曲库导入</span></div>';
    return;
  }
  host.innerHTML = list.map((s) => `
    <div class="mc-item ${s.id === app.selectedSongId ? 'on' : ''}" data-lib-pick="${esc(s.id)}" title="${esc(s.title)}">
      <span class="mc-dot"></span>
      <span class="mc-name">${esc(s.title)}${s.favorite ? ' ★' : ''}</span>
      <span class="mc-bpm">${Math.round(s.bpm)} BPM</span>
    </div>`).join('');
  host.querySelectorAll('[data-lib-pick]').forEach((el) => {
    el.addEventListener('click', () => selectSong(el.dataset.libPick));
  });
}

// ══════════════════════ HUD 构建与刷新 ══════════════════════
let hudWeaponEls = [];
let hudCache = {};
function buildHudWeapons() {
  const host = $('hud-weapons');
  host.innerHTML = '';
  hudWeaponEls = WEAPONS.map((w, i) => {
    const d = document.createElement('div');
    d.className = 'wp-slot';
    d.style.setProperty('--wc', w.color);
    d.innerHTML = `<span class="wp-key">${i + 1} / ${['Q', 'Q/E', 'E'][i]}</span><span class="wp-name"><span class="wp-ic">${w.icon}</span>${esc(w.name)}</span><span class="wp-cd"></span>`;
    host.appendChild(d);
    return d;
  });
  const dots = $('hud-beat-dots');
  dots.innerHTML = '<i></i><i></i><i></i><i></i>';
  const en = $('hud-energy');
  en.innerHTML = '<i></i>'.repeat(8);
}
const hudBeatDots = () => $('hud-beat-dots').children;
const hudEnergyBars = () => $('hud-energy').children;

function setText(el, key, v) {
  if (!el) return;
  if (hudCache[key] !== v) { hudCache[key] = v; el.textContent = v; }
}
function setClass(el, key, cls, on) {
  if (!el) return;
  const k = key + cls;
  if (hudCache[k] === on) return;
  hudCache[k] = on;
  el.classList.toggle(cls, on);
}
function setScale(el, v) {
  if (!el) return;
  el.style.transform = `scaleX(${clamp(v, 0, 1).toFixed(4)})`;
}

function updateHud(now) {
  if (!game) return;
  const h = game.getHud();
  // 场景主题跟随关卡
  if (h.sceneIndex !== app.themeScene) applySceneTheme(h.sceneIndex);

  // 分数 / 连击
  setText($('hud-score'), 'score', Math.round(h.score).toLocaleString('en-US'));
  setText($('hud-combo'), 'combo', String(h.combo));
  setText($('hud-mult'), 'mult', `×${h.mult.toFixed(2)}`);
  setClass($('hud-combo-row'), 'combo', 'on', h.combo >= 2);
  const bar = $('hud-combo-bar');
  if (bar) bar.style.transform = `scaleX(${clamp(h.comboT / 3.6, 0, 1).toFixed(3)})`;

  // 关卡标签
  setText($('hud-stage-tag'), 'stag', `${h.scene.stage} · ${h.scene.name}${h.mode === 'boss' ? ' · BOSS RUSH' : ` · ${h.stagesCleared}/${h.totalStages}`}`);

  // Boss 血条
  const bossEl = $('hud-boss');
  const hasBoss = !!h.boss && (h.boss.active || h.boss.entering || h.boss.dying);
  setClass(bossEl, 'boss', 'is-hidden', !hasBoss);
  if (h.boss) {
    bossEl.style.setProperty('--boss-c', h.boss.color);
    bossEl.style.setProperty('--boss-c2', h.boss.color2);
    setText($('hud-boss-en'), 'ben', h.boss.en);
    setText($('hud-boss-name'), 'bname', h.boss.name);
    setText($('hud-boss-phase'), 'bphase', h.boss.dying ? 'BREAK' : `PHASE ${h.boss.phase}`);
    const ratio = h.boss.maxHp > 0 ? h.boss.hp / h.boss.maxHp : 0;
    setScale($('hud-boss-fill'), ratio);
    setScale($('hud-boss-lag'), h.boss.maxHp > 0 ? h.boss.hpDelayed / h.boss.maxHp : 0);
    const pips = bossEl.querySelectorAll('.boss-pips i');
    pips.forEach((p, i) => p.classList.toggle('on', !h.boss.dying && i < h.boss.phase));
  }

  // 歌曲 / 节拍
  setText($('hud-song-title'), 'stitle', h.songTitle || '—');
  setText($('hud-song-artist'), 'sartist', h.songArtist || 'PRISM RUSH');
  setText($('hud-bpm'), 'sbpm', String(Math.round(h.bpm)));
  const bd = hudBeatDots();
  const bi = h.beat.beatInBar;
  const beatOn = h.beat.phase < 0.32;
  for (let i = 0; i < bd.length; i++) bd[i].classList.toggle('on', i === bi && beatOn);
  const eb = hudEnergyBars();
  const en = clamp(h.energy, 0.02, 1);
  for (let i = 0; i < eb.length; i++) {
    const f = 0.25 + 0.75 * Math.abs(Math.sin(this_t(now) * 0.004 + i * 0.9));
    eb[i].style.height = `${Math.round(3 + 15 * en * f)}px`;
  }

  // 生命 / 超载 / 冲刺
  setScale($('hud-hp-fill'), h.hp / Math.max(1, h.maxHp));
  const hpLag = $('hud-hp-lag');
  if (hpLag) hpLag.style.width = `${clamp((h.hp / Math.max(1, h.maxHp)) * 100, 0, 100).toFixed(1)}%`;
  setText($('hud-hp-num'), 'hp', String(Math.ceil(h.hp)));
  const odActive = h.odActive > 0;
  setScale($('hud-od-fill'), odActive ? h.odActive / h.odDur : h.overdrive);
  const odTrack = $('hud-od-track');
  setClass(odTrack, 'od', 'full', !odActive && h.overdrive >= 0.999);
  setClass(odTrack, 'od', 'active', odActive);
  setText($('hud-od-num'), 'odn', odActive ? `${h.odActive.toFixed(1)}s` : `${Math.round(h.overdrive * 100)}%`);
  setText($('hud-od-hint'), 'odh', odActive ? 'OVERDRIVE!!' : h.overdrive >= 0.999 ? 'F / 右键 / Y 超载就绪' : 'SPACE 冲刺');
  setScale($('hud-dash-fill'), 1 - h.dashCd / Math.max(0.01, h.dashMax));

  // 武器栏
  hudWeaponEls.forEach((el, i) => {
    el.classList.toggle('on', i === h.weapon);
    el.style.opacity = i === h.weapon ? '' : (h.odActive > 0 ? '0.8' : '');
  });

  // 横幅（关卡开场）
  const banner = $('hud-banner');
  const showBanner = h.state === 'playing' && h.stageIntroT > 0;
  setClass(banner, 'banner', 'is-hidden', !showBanner);
  if (showBanner) {
    banner.style.opacity = String(clamp(h.stageIntroT / 0.55, 0, 1).toFixed(2));
    setText($('hud-banner-stage'), 'bstage', h.scene.stage);
    setText($('hud-banner-name'), 'bname2', h.scene.name);
    setText($('hud-banner-en'), 'ben2', h.scene.en);
    setText($('hud-banner-tag'), 'btag', h.scene.tagline);
  }

  // Boss 预警
  const warn = $('hud-warn');
  const showWarn = h.state === 'playing' && h.bossWarned && !h.boss;
  setClass(warn, 'warn', 'is-hidden', !showWarn);
  if (showWarn) setText($('hud-warn-sub'), 'warnsub', `「${h.scene.boss.name}」${h.scene.boss.en} 接近中 · BOSS APPROACHING`);

  // 转场
  const trEl = $('hud-transition');
  const tr = h.transition;
  const showTr = h.state === 'transition' && tr;
  setClass(trEl, 'tr', 'is-hidden', !showTr);
  if (showTr) {
    setText($('hud-tr-kicker'), 'trk', tr.last ? (h.mode === 'boss' ? 'BOSS DEFEATED' : 'ALL STAGES CLEAR') : 'STAGE CLEAR');
    setText($('hud-tr-name'), 'trn', `${tr.clearedName} · 制霸`);
    setText($('hud-tr-next'), 'trx', tr.last ? 'RESULT ▸' : `NEXT → ${SCENES[tr.nextIndex].name} ${SCENES[tr.nextIndex].en}`);
    trEl.style.opacity = String(clamp(Math.min(tr.t / 0.35, (tr.dur - tr.t) / 0.35), 0, 1).toFixed(2));
  }

  // 超载字样
  setClass($('hud-odfx'), 'odfx', 'is-hidden', !(h.odActive > 0 && h.state === 'playing'));

  // 中央提示（短期）
  if (app.centerToast && now < app.centerToast.until) {
    const ct = $('hud-toast');
    setText(ct, 'ctext', app.centerToast.text);
    ct.classList.remove('is-hidden');
  } else {
    $('hud-toast').classList.add('is-hidden');
  }

  // 覆盖层可见性与状态
  setClass($('overlay-pause'), 'ovp', 'is-hidden', app.overlay !== 'pause');
}

function this_t(now) { return now; }

// ══════════════════════ 曲库 UI ══════════════════════
function renderWaveBars(container, wave, bars = 32) {
  let html = '';
  for (let i = 0; i < bars; i++) {
    const v = wave && wave.length ? wave[Math.floor((i / bars) * wave.length)] : 30;
    html += `<i style="height:${clamp(v, 8, 100)}%"></i>`;
  }
  container.innerHTML = html;
}

function drawDetailWave(song) {
  const cv = $('lib-wave-canvas');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const cs = getComputedStyle(document.documentElement);
  const c1 = cs.getPropertyValue('--c1').trim() || '#35f4ff';
  const c2 = cs.getPropertyValue('--c2').trim() || '#ff46d8';
  const wave = song?.wave || [];
  const n = 120;
  const gap = 2;
  const bw = W / n - gap;
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, c1); grad.addColorStop(0.55, '#ffffff'); grad.addColorStop(1, c2);
  ctx.fillStyle = grad;
  ctx.shadowColor = c1; ctx.shadowBlur = 10;
  for (let i = 0; i < n; i++) {
    const v = wave.length ? wave[Math.floor((i / n) * wave.length)] / 100 : 0.3;
    const h = Math.max(6, v * (H - 20));
    const x = i * (bw + gap) + gap / 2;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.roundRect(x, H / 2 - h / 2, bw, h, 3);
    ctx.fill();
  }
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, H / 2 - 0.5, W, 1);
  ctx.globalAlpha = 1;
}

function filteredLibrary() {
  const q = app.libSearch.trim().toLowerCase();
  const list = library.songs;
  if (!q) return list;
  return list.filter((s) => `${s.title} ${s.artist} ${s.format} ${s.album}`.toLowerCase().includes(q));
}

function renderLibrary() {
  const host = $('lib-list');
  const list = filteredLibrary();
  if (!list.length) {
    host.innerHTML = `<div class="lib-empty">${library.songs.length ? '没有匹配的曲目' : '曲库为空 — 点击上方「导入歌曲」或把音频文件拖进窗口'}</div>`;
  } else {
    host.innerHTML = list.map((s) => {
      const wave = s.wave || [];
      let bars = '';
      for (let i = 0; i < 14; i++) {
        const v = wave.length ? wave[Math.floor((i / 14) * wave.length)] : 30;
        bars += `<i style="height:${clamp(v, 8, 100)}%"></i>`;
      }
      const playing = app.previewId === s.id;
      return `
      <div class="lib-row ${s.id === app.libDetailId ? 'on' : ''} ${playing ? 'playing' : ''}" data-nav data-action="lib-row" data-id="${esc(s.id)}">
        <button class="lr-play" data-action="lib-play" data-id="${esc(s.id)}" title="试听">${playing ? '■' : '▶'}</button>
        <div class="lr-main">
          <div class="lr-title">${s.favorite ? '<span class="tag fav">★</span>' : ''}<span>${esc(s.title)}</span><span class="tag ${s.source === 'builtin' ? 'builtin' : 'user'}">${s.source === 'builtin' ? '内置' : '用户'}</span></div>
          <div class="lr-sub">${esc(s.artist)} · ${fmtTime(s.duration)} · ${(s.format || '').toUpperCase()}${s.source === 'builtin' && s.scene ? ' · ' + esc(SCENES.find((x) => x.id === s.scene)?.name || '') : ''}</div>
        </div>
        <div class="lr-right">
          <div class="lr-wave">${bars}</div>
          <span class="lr-bpm">${Math.round(s.bpm)}</span>
        </div>
      </div>`;
    }).join('');
  }
  refreshLibDetail();
}

function refreshLibDetail() {
  let s = library.get(app.libDetailId);
  if (!s) { s = library.get(app.selectedSongId) || library.songs[0] || null; app.libDetailId = s?.id || null; }
  if (!s) {
    $('lib-detail-title').textContent = '—';
    $('lib-detail-artist').textContent = '未选择曲目';
    $('lib-detail-meta').innerHTML = '';
    drawDetailWave(null);
    return;
  }
  $('lib-detail-title').textContent = s.title;
  $('lib-detail-artist').textContent = `${s.artist}${s.album ? ' · ' + s.album : ''}`;
  drawDetailWave(s);
  const sizeMb = s.size ? (s.size / 1048576).toFixed(2) + ' MB' : '—';
  const pts = s.wave && s.wave.length ? s.wave.length : 0;
  $('lib-detail-meta').innerHTML = [
    `BPM <b>${Math.round(s.bpm)}</b>`,
    `时长 ${fmtTime(s.duration)}`,
    `格式 ${(s.format || '—').toUpperCase()}`,
    `大小 ${sizeMb}`,
    `来源 ${songSourceLabel(s)}`,
    s.id === app.selectedSongId ? '当前选用 ✓' : '未选用',
  ].map((t) => `<span>${t}</span>`).join('');
  $('lib-preview-label').textContent = app.previewId === s.id ? '■ 停止' : '▶ 试听';
  $('lib-fav-label').textContent = s.favorite ? '★ 已收藏' : '☆ 收藏';
}

function setLibStatus(text, isErr = false) {
  const el = $('lib-import-status');
  el.textContent = text || '';
  el.classList.toggle('err', !!isErr);
}

async function handleImport(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (app.importing) { toast('正在导入中，请稍候…'); return; }
  app.importing = true;
  setLibStatus(`准备导入 ${files.length} 个文件…`);
  try {
    const rep = await library.importFiles(files, (done, total, msg) => {
      setLibStatus(msg || `正在导入 ${done}/${total}…`);
    });
    const added = rep.added.length;
    if (added) {
      app.libDetailId = rep.added[0].id;
      selectSong(rep.added[0].id, { silent: true });
    }
    const parts = [];
    if (added) parts.push(`成功导入 ${added} 首`);
    if (rep.failed.length) parts.push(`${rep.failed.length} 个失败：${rep.failed.slice(0, 3).join('；')}${rep.failed.length > 3 ? '…' : ''}`);
    if (rep.rejected.length) parts.push(`${rep.rejected.length} 个格式不支持`);
    const line = parts.join(' · ') || '没有导入任何文件';
    setLibStatus(line, rep.failed.length > 0 && added === 0);
    toast(line, added ? 'ok' : 'err', 3600);
    renderLibrary();
    refreshMenuLibrary();
    refreshSelectedSongInfo();
  } catch (err) {
    setLibStatus(`导入失败：${err.message || err}`, true);
    toast(`导入失败：${err.message || err}`, 'err');
  } finally {
    app.importing = false;
  }
}

function stopPreview() {
  if (app.previewAudio) {
    try { app.previewAudio.onended = null; app.previewAudio.onerror = null; app.previewAudio.pause(); } catch { /* noop */ }
    app.previewAudio = null;
  }
  app.previewId = null;
  if (app.modal === 'library') renderLibrary();
}

async function togglePreview(id) {
  if (app.previewId === id) { stopPreview(); return; }
  stopPreview();
  const s = library.get(id);
  if (!s) return;
  if (!s.url) { toast('该曲目暂无可用音频地址', 'err'); return; }
  try {
    const a = new Audio(s.url);
    a.volume = clamp(settings.music / 100, 0, 1) * 0.9;
    a.onended = () => { if (app.previewAudio === a) { app.previewId = null; app.previewAudio = null; if (app.modal === 'library') renderLibrary(); } };
    a.onerror = () => { toast('浏览器无法播放该音频（格式可能不受支持）', 'err'); if (app.previewAudio === a) stopPreview(); };
    app.previewAudio = a;
    app.previewId = id;
    await a.play();
    if (app.modal === 'library') renderLibrary();
  } catch (err) {
    app.previewId = null; app.previewAudio = null;
    toast(`试听失败：${err.message || err}`, 'err');
    if (app.modal === 'library') renderLibrary();
  }
}

// ══════════════════════ 弹窗 / 覆盖层管理 ══════════════════════
const MODAL_IDS = { library: 'modal-library', settings: 'modal-settings', help: 'modal-help', prompt: 'modal-prompt', confirm: 'modal-confirm' };

function openModal(name) {
  if (app.inGame && app.overlay !== 'pause') return;
  if (app.modal && app.modal !== name) closeModal(true);
  app.modal = name;
  Object.entries(MODAL_IDS).forEach(([k, id]) => $(id).classList.toggle('is-hidden', k !== name));
  if (name === 'library') {
    app.libDetailId = app.selectedSongId;
    renderLibrary();
    setLibStatus('');
  } else if (name === 'settings') {
    syncSettingsUI();
  }
  clearNavFocus();
  setTimeout(() => {
    if (name === 'prompt') { $('prompt-input').focus(); $('prompt-input').select(); }
    else focusFirstNav();
  }, 30);
  uiSound('ui');
}

function closeModal(force = false) {
  if (!app.modal) return;
  if (app.modal === 'prompt' || app.modal === 'confirm') {
    app.promptCb = null; app.confirmCb = null; app.dialogParent = null;
  } else if (!force) {
    if (app.modal === 'library') stopPreview();
  }
  Object.values(MODAL_IDS).forEach((id) => $(id).classList.add('is-hidden'));
  app.modal = null;
  if (app.overlay === 'pause') { $('overlay-pause').classList.remove('is-hidden'); }
  clearNavFocus();
  uiSound('ui');
  // 暂停/结算遮罩上打开的弹窗关闭后，把焦点还给遮罩按钮（手柄 / 键盘可继续导航）
  if (app.overlay === 'pause' || app.overlay === 'result') setTimeout(() => { if (!app.modal) focusFirstNav(); }, 30);
}

function rememberDialogParent() {
  app.dialogParent = (app.modal && app.modal !== 'prompt' && app.modal !== 'confirm')
    ? app.modal
    : (app.dialogParent === 'prompt' || app.dialogParent === 'confirm' ? null : (app.dialogParent || null));
}

/** 关闭 prompt / confirm 后回到来源弹窗（如曲库管理、设置），没有来源则回到主菜单 */
function closeDialogToParent() {
  const parent = app.dialogParent && app.dialogParent !== 'prompt' && app.dialogParent !== 'confirm' ? app.dialogParent : null;
  app.dialogParent = null;
  app.promptCb = null; app.confirmCb = null;
  Object.values(MODAL_IDS).forEach((id) => $(id).classList.add('is-hidden'));
  app.modal = null;
  if (parent && MODAL_IDS[parent]) {
    app.modal = parent;
    $(MODAL_IDS[parent]).classList.remove('is-hidden');
    if (parent === 'library') {
      if (!app.libDetailId) app.libDetailId = app.selectedSongId;
      renderLibrary();
    } else if (parent === 'settings') {
      syncSettingsUI();
    }
    clearNavFocus();
    setTimeout(() => { if (app.modal === parent) focusFirstNav(); }, 30);
  } else {
    clearNavFocus();
  }
  uiSound('ui');
}

function openPrompt({ kicker = 'RENAME', title = '重命名曲目', value = '', okLabel = '确定', onOk }) {
  $('prompt-kicker').textContent = kicker;
  $('prompt-title').textContent = title;
  $('prompt-input').value = value;
  app.promptCb = onOk;
  rememberDialogParent();
  const okBtn = document.querySelector('#modal-prompt [data-action="prompt-ok"] b');
  if (okBtn) okBtn.textContent = okLabel;
  openModal('prompt');
}

function submitPrompt() {
  const v = $('prompt-input').value.trim();
  const cb = app.promptCb;
  closeDialogToParent();
  if (cb) cb(v);
}

function openConfirm({ title = '确认删除？', sub = '该操作不可撤销', onYes }) {
  $('confirm-title').textContent = title;
  $('confirm-sub').textContent = sub;
  app.confirmCb = onYes;
  rememberDialogParent();
  openModal('confirm');
}

// ══════════════════════ 曲库操作 ══════════════════════
async function libRename() {
  const s = library.get(app.libDetailId);
  if (!s) return;
  if (s.source === 'builtin') { toast('内置曲目不可重命名（复制到本机曲库后即可修改）'); return; }
  openPrompt({
    kicker: 'RENAME TRACK', title: '重命名曲目', value: s.title, okLabel: '保存',
    onOk: async (v) => {
      if (!v) return;
      try {
        await library.update(s.id, { title: v });
        toast('已重命名', 'ok');
        if (app.modal === 'library') renderLibrary();
        refreshMenuLibrary();
        if (app.selectedSongId === s.id) refreshSelectedSongInfo();
      } catch (err) { toast(`重命名失败：${err.message}`, 'err'); }
    },
  });
}

async function libToggleFav() {
  const s = library.get(app.libDetailId);
  if (!s) return;
  try {
    await library.update(s.id, { favorite: !s.favorite });
    toast(s.favorite ? '已加入收藏 ★' : '已取消收藏', 'ok', 1500);
    if (app.modal === 'library') renderLibrary();
    refreshMenuLibrary();
    refreshSelectedSongInfo();
  } catch (err) { toast(`操作失败：${err.message}`, 'err'); }
}

function libDelete() {
  const s = library.get(app.libDetailId);
  if (!s) return;
  if (s.source === 'builtin') { toast('内置原创曲目不可删除'); return; }
  openConfirm({
    title: `删除「${s.title}」？`,
    sub: '将从曲库中永久移除该曲目及其音频文件',
    onYes: async () => {
      try {
        if (app.previewId === s.id) stopPreview();
        await library.remove(s.id);
        toast('已删除', 'ok');
        if (app.selectedSongId === s.id) {
          const next = library.songs[0] || null;
          app.selectedSongId = next ? next.id : null;
        }
        app.libDetailId = app.selectedSongId;
        if (app.modal === 'library') renderLibrary();
        refreshMenuLibrary();
        refreshSelectedSongInfo();
      } catch (err) { toast(`删除失败：${err.message}`, 'err'); }
    },
  });
}

async function libScan() {
  if (library.mode === 'desktop') {
    let lastPath = '';
    try { lastPath = localStorage.getItem('prism-scan-path') || ''; } catch { /* ignore */ }
    openPrompt({
      kicker: 'SCAN FOLDER', title: '输入要扫描的文件夹路径', value: lastPath, okLabel: '开始扫描',
      onOk: async (v) => {
        if (!v) return;
        try { localStorage.setItem('prism-scan-path', v); } catch { /* ignore */ }
        setLibStatus(`正在扫描 ${v} …`);
        try {
          const j = await library.scanFolder(v);
          const added = j.added?.length ?? j.songs?.length ?? 0;
          const msg = `扫描完成：新增 ${added} 首${j.skipped ? `，跳过 ${j.skipped} 首` : ''}${j.errors?.length ? `，${j.errors.length} 个失败` : ''}`;
          setLibStatus(msg);
          toast(msg, added ? 'ok' : '');
          if (j.added?.length) app.libDetailId = j.added[0].id;
        } catch (err) {
          setLibStatus(`扫描失败：${err.message}`, true);
          toast(`扫描失败：${err.message}`, 'err');
        }
        if (app.modal === 'library') renderLibrary();
        refreshMenuLibrary();
        refreshSelectedSongInfo();
      },
    });
  } else {
    $('lib-dir-input').click();
  }
}

function libUseAndStart() {
  const s = library.get(app.libDetailId);
  if (!s) { toast('请先选择一首曲目', 'err'); return; }
  selectSong(s.id);
  stopPreview();
  closeModal();
  startRun(app.mode);
}

// ══════════════════════ 设置 UI ══════════════════════
function syncSettingsUI() {
  $('set-music').value = String(settings.music);
  $('set-music-val').textContent = String(settings.music);
  $('set-sfx').value = String(settings.sfx);
  $('set-sfx-val').textContent = String(settings.sfx);
  $('set-light').value = String(settings.light);
  $('set-light-val').textContent = String(settings.light);
  document.querySelectorAll('#set-quality button').forEach((b) => b.classList.toggle('on', b.dataset.q === settings.quality));
  document.querySelectorAll('#set-rumble button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === !!settings.rumble));
  document.querySelectorAll('#set-ui-sfx button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === !!settings.uiSfx));
}

function applySettings({ resize = false } = {}) {
  if (game) {
    game.audio.setVolumes({ music: settings.music / 100, sfx: settings.sfx / 100 });
    if (resize) { game.applyQuality(settings.quality); game.setLight(settings.light / 100); }
  }
  input.rumbleEnabled = !!settings.rumble;
  const pv = app.previewAudio;
  if (pv) pv.volume = clamp(settings.music / 100, 0, 1) * 0.9;
}

function bindSettings() {
  $('set-music').addEventListener('input', (e) => {
    settings.music = clamp(Number(e.target.value) || 0, 0, 100);
    $('set-music-val').textContent = String(settings.music);
    applySettings(); saveSettings();
  });
  $('set-sfx').addEventListener('input', (e) => {
    settings.sfx = clamp(Number(e.target.value) || 0, 0, 100);
    $('set-sfx-val').textContent = String(settings.sfx);
    applySettings(); saveSettings();
  });
  $('set-sfx').addEventListener('change', () => uiSound('select'));
  $('set-light').addEventListener('input', (e) => {
    settings.light = clamp(Math.round(Number(e.target.value) || 100), 40, 160);
    $('set-light-val').textContent = String(settings.light);
    if (game) game.setLight(settings.light / 100);
    saveSettings();
  });
  document.querySelectorAll('#set-quality button').forEach((b) => b.addEventListener('click', () => {
    settings.quality = b.dataset.q; saveSettings(); syncSettingsUI(); applySettings({ resize: true }); uiSound();
  }));
  document.querySelectorAll('#set-rumble button').forEach((b) => b.addEventListener('click', () => {
    settings.rumble = b.dataset.v === '1' ? 1 : 0; saveSettings(); syncSettingsUI(); applySettings();
    if (settings.rumble) input.rumble(0.5, 0.5, 150);
    uiSound();
  }));
  document.querySelectorAll('#set-ui-sfx button').forEach((b) => b.addEventListener('click', () => {
    settings.uiSfx = b.dataset.v === '1' ? 1 : 0; saveSettings(); syncSettingsUI(); uiSound('select');
  }));
}

// ══════════════════════ 开始 / 结束 / 返回菜单 ══════════════════════
function showMenu() {
  $('menu').classList.remove('is-hidden', 'is-leaving');
  $('hud').classList.add('is-hidden');
  app.inGame = false;
  app.overlay = null;
  $('overlay-pause').classList.add('is-hidden');
  $('overlay-result').classList.add('is-hidden');
  applySceneTheme(app.sceneIndex);
}

function hideMenu() {
  $('menu').classList.add('is-leaving');
  setTimeout(() => { if (app.inGame) $('menu').classList.add('is-hidden'); }, 360);
}

async function startRun(modeOverride) {
  if (app.inGame) return;
  const song = selectedSong();
  if (!song) { toast('曲库中还没有歌曲，请先导入或生成演示曲', 'err'); return; }
  if (!song.url) { toast('该曲目暂无可用音频地址', 'err'); return; }
  stopPreview();
  closeModal(true);
  const mode = modeOverride || app.mode;
  app.mode = mode;
  try {
    if (game.audio.ensure && game.audio.ensure() && game.audio.ctx?.state === 'suspended') {
      game.audio.ctx.resume().catch(() => {});
    }
    app.inGame = true;
    hideMenu();
    $('hud').classList.remove('is-hidden');
    hudCache = {};
    await game.startRun({ url: song.url, song, mode, difficulty: app.difficulty, sceneIndex: app.sceneIndex });
    applySceneTheme(app.sceneIndex);
    $('overlay-pause').classList.add('is-hidden');
    $('overlay-result').classList.add('is-hidden');
    app.overlay = null;
  } catch (err) {
    console.error('[startRun]', err);
    app.inGame = false;
    game.quitToMenu();
    showMenu();
    toast(`无法播放「${song.title}」：${err.message || err}。请尝试其它曲目或格式`, 'err', 4200);
  }
}

function backToMenu() {
  stopPreview();
  app.overlay = null;
  game.quitToMenu();
  app.inGame = false;
  $('overlay-pause').classList.add('is-hidden');
  $('overlay-result').classList.add('is-hidden');
  $('menu').classList.add('is-hidden');
  requestAnimationFrame(() => {
    $('menu').classList.remove('is-hidden', 'is-leaving');
  });
  $('hud').classList.add('is-hidden');
  applySceneTheme(app.sceneIndex);
  clearNavFocus();
}

// 单窗口内嵌模式：停止音乐/音效、回到主菜单待机态，并通知 CPUI 宿主隐藏游戏视图（恢复音乐中枢界面）
function exitToHub() {
  if (!EMBEDDED) return;
  try {
    if (app.modal) { try { closeModal(); } catch { /* ignore */ } }
    stopPreview();
    if (game) {
      try { game.quitToMenu(); } catch (err) { console.warn('[exitToHub] quitToMenu', err); }
    }
    app.overlay = null;
    app.inGame = false;
    $('overlay-pause').classList.add('is-hidden');
    $('overlay-result').classList.add('is-hidden');
  } catch (err) { console.warn('[exitToHub]', err); }
  try { window.chrome.webview.postMessage(JSON.stringify({ type: 'hub-exit' })); } catch (err) { console.warn('[exitToHub] postMessage', err); }
}

async function restartRun() {
  if (!app.inGame) return;
  app.overlay = null;
  $('overlay-pause').classList.add('is-hidden');
  $('overlay-result').classList.add('is-hidden');
  hudCache = {};
  try {
    await game.restart();
  } catch (err) {
    toast(`重新开始失败：${err.message || err}`, 'err');
  }
}

function showResultOverlay(stats, win) {
  app.overlay = 'result';
  app.resultShownAt = performance.now();
  $('overlay-pause').classList.add('is-hidden');
  const dlg = document.querySelector('#overlay-result .dialog');
  dlg.classList.toggle('win', win);
  $('res-kicker').textContent = win ? (stats.mode === 'boss' ? 'BOSS DEFEATED' : 'MISSION COMPLETE') : 'GAME OVER';
  $('res-title').textContent = win ? (stats.mode === 'boss' ? '首领击破' : '棱镜制霸') : '星海陨落';
  $('res-sub').textContent = win
    ? `${stats.mode === 'boss' ? '直击首领' : '四幕巡演'}完成 · 最终场景「${stats.sceneName}」`
    : `止步于「${stats.sceneName}」· 已通关 ${stats.stages} 幕`;
  let rank;
  const sc = stats.score;
  if (win) rank = sc >= 140000 ? 'S+' : sc >= 85000 ? 'S' : 'A';
  else rank = sc >= 60000 ? 'B' : sc >= 25000 ? 'C' : 'D';
  $('res-rank').textContent = rank;
  $('res-score').textContent = Math.round(stats.score).toLocaleString('en-US');
  $('res-combo').textContent = String(stats.maxCombo);
  $('res-kills').textContent = String(stats.kills);
  $('res-graze').textContent = String(stats.grazes);
  $('res-acc').textContent = `${Math.round(stats.accuracy * 100)}%`;
  $('res-stages').textContent = stats.mode === 'boss' ? `${stats.stages}/1` : `${stats.stages}/${SCENES.length}`;
  $('res-time').textContent = fmtTime(stats.time);
  const d = DIFFICULTIES.find((x) => x.id === stats.difficulty);
  $('res-diff').textContent = d ? d.name : stats.difficulty;
  $('overlay-result').classList.remove('is-hidden');
  clearNavFocus();
  setTimeout(() => { if (app.overlay === 'result') focusFirstNav(); }, 80);
  uiSound(win ? 'overdrive' : 'hurt');
}

// ══════════════════════ 手柄 / 键盘菜单焦点导航 ══════════════════════
const nav = { dir: null, holdT: 0, repeatT: 0, lastMove: 0 };

function activeScope() {
  if (app.modal) return $(MODAL_IDS[app.modal]);
  if (app.overlay === 'pause') return $('overlay-pause');
  if (app.overlay === 'result') return $('overlay-result');
  if (!app.inGame) return $('menu');
  return null;
}

function navFocusables(scope) {
  if (!scope) return [];
  return Array.from(scope.querySelectorAll('[data-nav]')).filter((el) => {
    if (el.disabled) return false;
    if (el.closest('.is-hidden')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

function clearNavFocus() {
  document.querySelectorAll('.nav-focus').forEach((el) => el.classList.remove('nav-focus'));
}

function setNavFocus(el) {
  if (!el) return;
  clearNavFocus();
  el.classList.add('nav-focus');
  try { el.focus({ preventScroll: false }); } catch { /* ignore */ }
}

function focusFirstNav() {
  const scope = activeScope();
  if (!scope) return;
  if (scope.contains(document.activeElement) && document.activeElement.classList.contains('nav-focus')) return;
  const list = navFocusables(scope);
  if (list.length) setNavFocus(list[0]);
}

function navMove(dir) {
  const scope = activeScope();
  if (!scope) return;
  const list = navFocusables(scope);
  if (!list.length) return;
  const cur = list.find((el) => el.classList.contains('nav-focus')) || (scope.contains(document.activeElement) ? document.activeElement : null);
  if (!cur) { setNavFocus(list[0]); return; }
  const a = cur.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bestScore = Infinity;
  for (const el of list) {
    if (el === cur) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const dx = cx - ax, dy = cy - ay;
    let primary, secondary;
    if (dir === 'left') { if (dx > -6) continue; primary = -dx; secondary = Math.abs(dy); }
    else if (dir === 'right') { if (dx < 6) continue; primary = dx; secondary = Math.abs(dy); }
    else if (dir === 'up') { if (dy > -6) continue; primary = -dy; secondary = Math.abs(dx); }
    else { if (dy < 6) continue; primary = dy; secondary = Math.abs(dx); }
    // 对齐奖励：垂直于移动方向重叠更多者优先
    const overlap = dir === 'left' || dir === 'right'
      ? Math.max(0, Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top))
      : Math.max(0, Math.min(a.right, r.right) - Math.max(a.left, r.left));
    const score = primary + secondary * 2.4 - overlap * 0.9;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { setNavFocus(best); uiSound('ui'); }
}

function navConfirm() {
  const scope = activeScope();
  if (!scope) return;
  let el = scope.querySelector('.nav-focus');
  if (!el || !scope.contains(el)) el = (scope.contains(document.activeElement) ? document.activeElement : null);
  if (!el && scope.id === 'modal-library') {
    const first = navFocusables(scope)[0];
    if (first) { first.click(); return; }
  }
  if (el && el.offsetParent !== null) el.click();
}

function navBack() {
  if (app.modal) {
    if (app.modal === 'prompt' || app.modal === 'confirm') closeDialogToParent();
    else closeModal();
    return;
  }
  if (app.overlay === 'pause') { game.setPaused(false); return; }
  if (app.overlay === 'result') { if (performance.now() - app.resultShownAt > 500) restartRun(); }
}

function handleNavInput(now) {
  const gp = input.gamepad;
  const scope = activeScope();
  // 游戏进行中（非暂停/非结算）不参与菜单导航
  if (!scope) { nav.dir = null; return; }
  const typing = document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA');
  let dir = null;
  // 键盘
  if (!typing) {
    if (input.hit('ArrowLeft', 'KeyA')) dir = 'left';
    else if (input.hit('ArrowRight', 'KeyD')) dir = 'right';
    else if (input.hit('ArrowUp', 'KeyW')) dir = 'up';
    else if (input.hit('ArrowDown', 'KeyS')) dir = 'down';
    if (dir) { navMove(dir); input.just.clear(); }
    if (input.hit('Enter', 'NumpadEnter', 'Space')) {
      if (!(document.activeElement && document.activeElement.classList.contains('nav-focus') && scope.id === 'modal-library' && document.activeElement.tagName === 'INPUT')) {
        navConfirm(); input.just.delete('Enter'); input.just.delete('NumpadEnter'); input.just.delete('Space');
      }
    }
    if (input.hit('Escape')) { navBack(); input.just.delete('Escape'); }
  }
  // 手柄：十字键 + 左摇杆
  if (gp.connected) {
    let gdir = null;
    if (gp.dpadLeft || gp.lx < -0.55) gdir = 'left';
    else if (gp.dpadRight || gp.lx > 0.55) gdir = 'right';
    else if (gp.dpadUp || gp.ly < -0.55) gdir = 'up';
    else if (gp.dpadDown || gp.ly > 0.55) gdir = 'down';
    if (gdir) {
      if (gdir !== nav.dir) { nav.dir = gdir; nav.holdT = now + 330; navMove(gdir); }
      else if (now > nav.holdT) { navMove(gdir); nav.holdT = now + 150; }
    } else {
      nav.dir = null;
    }
    if (gp.just[0]) { navConfirm(); }
    if (gp.just[1]) { navBack(); }
  }
}

// ══════════════════════ 动作分发 ══════════════════════
const actions = {
  'start-tour': () => startRun('tour'),
  'start-boss': () => startRun('boss'),
  'open-library': () => openModal('library'),
  'open-settings': () => openModal('settings'),
  'open-help': () => openModal('help'),
  'close-modal': () => closeModal(),
  'resume': () => { if (game.state === 'paused') game.setPaused(false); },
  'restart': () => restartRun(),
  'to-menu': () => backToMenu(),
  'exit-hub': () => exitToHub(),
  'lib-import': () => $('lib-file-input').click(),
  'lib-scan': () => libScan(),
  'lib-use': () => libUseAndStart(),
  'lib-preview': () => { if (app.libDetailId) togglePreview(app.libDetailId); },
  'lib-rename': () => libRename(),
  'lib-fav': () => libToggleFav(),
  'lib-delete': () => libDelete(),
  'lib-play': (el) => { if (el.dataset.id) { app.libDetailId = el.dataset.id; togglePreview(el.dataset.id); } },
  'lib-row': (el) => {
    if (!el.dataset.id) return;
    app.libDetailId = el.dataset.id;
    if (el.classList.contains('lib-row')) {
      document.querySelectorAll('.lib-row').forEach((r) => r.classList.toggle('on', r.dataset.id === app.libDetailId));
    }
    refreshLibDetail();
    uiSound('ui');
  },
  'prompt-ok': () => submitPrompt(),
  'prompt-cancel': () => { closeDialogToParent(); },
  'confirm-yes': () => { const cb = app.confirmCb; closeDialogToParent(); if (cb) cb(); },
  'confirm-no': () => { closeDialogToParent(); },
};

function bindEvents() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) {
      // 右键超载等由游戏输入层处理；点击空白处取消导航焦点高亮
      if (!app.inGame) clearNavFocus();
      else if (app.modal) clearNavFocus();
      return;
    }
    const act = el.dataset.action;
    if (actions[act]) { e.preventDefault(); actions[act](el); }
  });

  $('lib-search').addEventListener('input', (e) => { app.libSearch = e.target.value; renderLibrary(); });
  $('lib-file-input').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) handleImport(files);
  });
  $('lib-dir-input').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) handleImport(files);
  });
  $('prompt-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitPrompt(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDialogToParent(); }
    e.stopPropagation();
  });

  // 点击模态背景关闭
  Object.values(MODAL_IDS).forEach((id) => {
    $(id).addEventListener('mousedown', (e) => {
      if (e.target === $(id) && id !== 'modal-prompt' && id !== 'modal-confirm') closeModal();
    });
  });

  // 全局键盘：F10 返回音乐中枢（内嵌模式）/ Esc 关闭模态 / 确认框
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F10' && EMBEDDED) { e.preventDefault(); exitToHub(); return; }
    if (e.key === 'Escape' && app.modal) {
      if (app.modal === 'prompt' || app.modal === 'confirm') closeDialogToParent();
      else if (app.modal !== 'library' || !document.activeElement || !['INPUT'].includes(document.activeElement.tagName)) closeModal();
    }
  });

  // 原生手柄连接事件
  window.addEventListener('prism-gamepad', (e) => {
    const { connected, name } = e.detail || {};
    const chip = $('gp-chip');
    chip.classList.toggle('on', !!connected);
    $('gp-name').textContent = connected ? `手柄已连接：${name}` : '未检测到手柄';
    if (connected) toast(`🎮 手柄已连接：${name}`, 'ok', 2200);
  });

  // 拖拽导入
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || app.inGame) return;
    e.preventDefault(); dragDepth++;
    $('drop-veil').classList.remove('is-hidden');
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e) && !app.inGame) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth <= 0) $('drop-veil').classList.add('is-hidden');
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e) || app.inGame) return;
    e.preventDefault(); dragDepth = 0;
    $('drop-veil').classList.add('is-hidden');
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) {
      if (app.modal !== 'library') openModal('library');
      handleImport(files);
    }
  });

  window.addEventListener('resize', () => { if (game) game.resize(); });
  window.addEventListener('blur', () => { /* keep */ });

  // 首次用户手势解锁 AudioContext
  const unlock = () => { try { game.audio.ensure(); } catch { /* noop */ } };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });
}

// ══════════════════════ 启动 ══════════════════════
async function boot() {
  buildHudWeapons();
  buildSceneStrip();
  buildDiffStrip();
  bindSettings();

  // 初始偏好
  try {
    const sd = localStorage.getItem('prism-difficulty');
    if (sd && DIFFICULTIES.some((d) => d.id === sd)) app.difficulty = sd;
  } catch { /* ignore */ }
  refreshDiffStrip();

  // 曲库
  const mode = await library.init();
  $('mode-chip').textContent = mode === 'desktop' ? '曲库模式：桌面曲库（Rust 后端）' : '曲库模式：本地浏览器曲库（IndexedDB）';
  library.addEventListener('change', () => {
    if (app.modal === 'library') renderLibrary();
    refreshMenuLibrary();
    refreshSelectedSongInfo();
    if (!app.selectedSongId || !library.get(app.selectedSongId)) {
      const fallback = library.songs[0];
      if (fallback) { app.selectedSongId = fallback.id; refreshSelectedSongInfo(); refreshMenuLibrary(); }
    }
  });

  // 选中曲目：query > 本地记忆 > 第一首
  const saved = (() => { try { return localStorage.getItem('prism-last-song'); } catch { return null; } })();
  const qSong = query.get('song');
  if (qSong && library.get(qSong)) app.selectedSongId = qSong;
  else if (saved && library.get(saved)) app.selectedSongId = saved;
  else if (library.songs[0]) app.selectedSongId = library.songs[0].id;

  // 场景参数
  const qScene = query.get('scene');
  if (qScene !== null && qScene !== '') {
    const num = Number(qScene);
    if (Number.isFinite(num) && num >= 0 && num < SCENES.length) app.sceneIndex = Math.floor(num);
    else {
      const i = SCENES.findIndex((s) => s.id === qScene);
      if (i >= 0) app.sceneIndex = i;
    }
  }
  if (query.get('mode') === 'boss') app.mode = 'boss';
  const qDiff = query.get('difficulty');
  if (qDiff && DIFFICULTIES.some((d) => d.id === qDiff)) app.difficulty = qDiff;

  // 游戏实例
  game = new PrismGame(canvas, input, {
    settings: { music: settings.music / 100, sfx: settings.sfx / 100 },
    onPauseChange: (paused) => {
      app.overlay = paused ? 'pause' : (app.overlay === 'pause' ? null : app.overlay);
      $('overlay-pause').classList.toggle('is-hidden', !paused);
      clearNavFocus();
      if (paused) {
        // 立即聚焦暂停面板首个按钮（不再等 40ms 定时器），随后再校正一次，保证手柄/键盘导航随时可用
        focusFirstNav();
        setTimeout(() => { if (game.state === 'paused') focusFirstNav(); }, 40);
      }
    },
    onGameOver: (stats) => { showResultOverlay(stats, false); },
    onVictory: (stats) => { showResultOverlay(stats, true); },
  });
  game.applyQuality(settings.quality);
  game.setLight(settings.light / 100);
  game.audio.setVolumes({ music: settings.music / 100, sfx: settings.sfx / 100 });
  applySceneTheme(app.sceneIndex);
  game.setAttract(app.sceneIndex);
  if (app.godMode) game.debugGod = true;

  refreshMenuLibrary();
  refreshSelectedSongInfo();
  bindEvents();
  syncSettingsUI();

  // 调试 / 自动化接口
  window.__PRISM__ = {
    game, input, library, app, SCENES, WEAPONS, DIFFICULTIES,
    start: (mode) => startRun(mode),
    select: (id) => selectSong(id),
    setScene: (i) => selectScene(i),
    setDifficulty: (id) => selectDifficulty(id),
    god: (v = true) => { game.debugGod = !!v; },
    skipToBoss: () => game.debugSkipToBoss(),
    killBoss: () => {
      const b = game.boss;
      if (b && b.active && !b.dying) {
        b.hp = 0;
        game.startBossDying();
      }
    },
    damageBoss: (n) => { const b = game.boss; if (b && b.active && !b.dying) game.damageBoss(n, b.x, b.y); },
    addScore: (n) => { game.score += n; },
    // 光强度：percent 40~160（100 = 默认），等价于拖动设置里的「光强度」滑条
    setLight: (percent) => {
      settings.light = clamp(Math.round(Number(percent) || 100), 40, 160);
      if (game) game.setLight(settings.light / 100);
      const el = $('set-light'), lv = $('set-light-val');
      if (el) el.value = String(settings.light);
      if (lv) lv.textContent = String(settings.light);
      saveSettings();
      return settings.light;
    },
    openLibrary: () => openModal('library'),
    exitToHub: () => exitToHub(),
    embedded: EMBEDDED,
    version: '1.0.0',
  };

  // 主循环
  let last = performance.now();
  let chipT = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, Math.max(0.0005, (now - last) / 1000));
    last = now;
    input.poll();
    try {
      game.frame(dt, now);
    } catch (err) {
      if (!loop._err) { loop._err = true; console.error('[frame]', err); }
    }
    if (app.inGame) updateHud(now);
    handleNavInput(now);
    // 手柄状态（防止某些浏览器不触发 connected 事件）
    if (now - chipT > 500) {
      chipT = now;
      const gp = input.gamepad;
      const chip = $('gp-chip');
      if (chip.classList.contains('on') !== !!gp.connected) {
        chip.classList.toggle('on', !!gp.connected);
        $('gp-name').textContent = gp.connected ? `手柄已连接：${gp.name}` : '未检测到手柄';
      }
    }
    input.endFrame();
  }
  requestAnimationFrame(loop);

  // 桌面版 query 自动开局
  const auto = query.get('autostart') === '1';
  if (auto) {
    setTimeout(() => {
      if (!app.inGame) {
        startRun(app.mode).then(() => {
          if (query.get('skipboss') === '1') setTimeout(() => game.debugSkipToBoss(), 400);
        });
      }
    }, 260);
  } else if (mode === 'desktop' && qSong) {
    toast('已从音乐中枢载入曲目 · 按 Enter / 点击「开始巡演」出发', '', 3200);
  }
}

boot().catch((err) => {
  console.error('[boot]', err);
  document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;left:16px;bottom:16px;z-index:99;padding:10px 14px;border-radius:10px;background:#3a0d1c;color:#ffd7de;font-size:13px">初始化失败：${esc(err.message || err)}</div>`);
});