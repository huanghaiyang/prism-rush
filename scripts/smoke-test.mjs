// PRISM RUSH 自动冒烟测试（无头 Edge/Chrome + 真实 GPU，失败回退 SwiftShader）
// 覆盖：桌面模式启动与主菜单、曲库弹窗、巡演开局、键鼠操作、暂停/恢复、Boss 战（登场/掉血/阶段/击杀/转场）、
//       直击 Boss 胜利结算、阵亡结算与重开、手柄（菜单导航 / 移动 / 射击 / 切武器 / 冲刺 / 暂停 / 震动）、
//       Web 模式（IndexedDB 导入音频 / 重命名 / 删除 / 开局）。
// 用法：npm run test [-- http://127.0.0.1:47820/ ] [--only=desktop|gamepad|web] [--no-shots]
//       环境变量：PRISM_URL、BROWSER_PATH、GPU=0（强制软件渲染）、HEADFUL=1、SMOKE_SHOTS=0
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const rawArgs = process.argv.slice(2);
const baseUrl = ((rawArgs.find((a) => /^https?:\/\//.test(a)) || process.env.PRISM_URL || 'http://127.0.0.1:47820/')).replace(/\/+$/, '') + '/';
const only = (rawArgs.find((a) => a.startsWith('--only=')) || '').slice(7);
const wantShots = process.env.SMOKE_SHOTS !== '0' && !rawArgs.includes('--no-shots');
const shotDir = path.join(root, 'docs', 'shots');
const tmpDir = path.join(root, '.tmp');
fs.mkdirSync(tmpDir, { recursive: true });
if (wantShots) fs.mkdirSync(shotDir, { recursive: true });
process.env.TEMP = process.env.TEMP || tmpDir;
process.env.TMP = process.env.TMP || tmpDir;

function loadPlaywright() {
  try { return require('playwright-core'); } catch { /* 继续尝试 */ }
  const tries = [process.env.PLAYWRIGHT_CORE, path.join(root, 'node_modules', 'playwright-core')].filter(Boolean);
  for (const p of tries) {
    for (const f of [p, path.join(p, 'index.js')]) {
      if (fs.existsSync(f)) return require(f);
    }
  }
  return null;
}

function findBrowser() {
  const env = process.env;
  const list = [];
  if (env.BROWSER_PATH) list.push(env.BROWSER_PATH);
  if (process.platform === 'win32') {
    if (env['ProgramFiles(x86)']) list.push(path.join(env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'));
    if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), path.join(env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'));
    if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'), path.join(env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe'));
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return list.find((p) => p && fs.existsSync(p)) || null;
}

// ───────────────────────── 断言与报告 ─────────────────────────
const results = [];
let failed = 0;
let sectionName = '';
function section(title) {
  sectionName = title;
  console.log(`\n── ${title} ──`);
}
function check(name, ok, detail = '') {
  const pass = !!ok;
  if (!pass) failed++;
  results.push({ section: sectionName, name, ok: pass, detail: String(detail ?? '') });
  console.log(`  ${pass ? '✓' : '✗'} ${name}${detail !== '' ? `  [${detail}]` : ''}`);
  return pass;
}
function info(name, detail = '') {
  results.push({ section: sectionName, name, ok: true, detail: String(detail ?? ''), note: true });
  console.log(`  · ${name}${detail !== '' ? `  [${detail}]` : ''}`);
}

// ───────────────────────── 页面辅助 ─────────────────────────
async function waitFn(page, fn, timeout = 8000, arg) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 80 });
    return true;
  } catch {
    return false;
  }
}
async function shot(page, name, clip) {
  if (!wantShots) return;
  try {
    await page.screenshot({ path: path.join(shotDir, `${name}.png`), type: 'png', ...(clip ? { clip } : {}) });
  } catch (err) {
    info(`截图 ${name} 失败`, err.message);
  }
}
function attachLogs(page, logs, tag) {
  page.on('pageerror', (e) => logs.push(`[${tag}][pageerror] ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') logs.push(`[${tag}][console.error] ${m.text()}`);
  });
}
async function newPage(ctx, query, logs, tag, initScript) {
  const page = await ctx.newPage();
  attachLogs(page, logs, tag);
  if (initScript) await page.addInitScript(initScript);
  await page.goto(baseUrl + query, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const ok = await waitFn(page, () => !!(window.__PRISM__ && window.__PRISM__.game), 20000);
  if (!ok) throw new Error(`页面未能在 20s 内初始化：${baseUrl + query}`);
  return page;
}

// 假手柄注入（Xbox 布局，standard mapping）
const FAKE_PAD_SCRIPT = `
(() => {
  const mk = () => ({ pressed: false, touched: false, value: 0 });
  const pad = {
    connected: true, id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
    index: 0, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, mk), timestamp: 0,
    vibrationActuator: { playEffect: (type, opts) => { window.__rumbleCalls = (window.__rumbleCalls || 0) + 1; window.__lastRumble = opts; return Promise.resolve('complete'); } },
  };
  navigator.getGamepads = () => [pad, null, null, null];
  window.__pad = pad;
  window.__padBtn = (i, v) => { const b = pad.buttons[i]; b.pressed = !!v; b.value = v ? 1 : 0; return true; };
  window.__padAxes = (lx, ly, rx, ry) => { pad.axes[0] = lx || 0; pad.axes[1] = ly || 0; pad.axes[2] = rx || 0; pad.axes[3] = ry || 0; return true; };
})();
`;

// ═════════════════════════ 套件 1：桌面模式 + 键鼠 + Boss ═════════════════════════
async function suiteDesktop(ctx) {
  const logs = [];
  const page = await newPage(ctx, '?desktop=1', logs, 'desktop');
  const { width: VW, height: VH } = page.viewportSize();

  // ── 1. 启动与主菜单 ──
  section('1. 桌面模式启动 / 主菜单');
  await page.waitForTimeout(700);
  const boot = await page.evaluate(() => {
    const p = window.__PRISM__;
    const menu = document.getElementById('menu');
    const hud = document.getElementById('hud');
    return {
      mode: p.library.mode, version: p.version,
      songs: p.library.songs.map((s) => ({ id: s.id, title: s.title, bpm: s.bpm, wave: Array.isArray(s.wave) ? s.wave.length : 0, source: s.source })),
      state: p.game.state,
      menuHidden: menu.classList.contains('is-hidden'), menuLeaving: menu.classList.contains('is-leaving'),
      hudHidden: hud.classList.contains('is-hidden'),
      menuItems: document.querySelectorAll('#menu-lib-list [data-lib-pick]').length,
      sceneCards: document.querySelectorAll('.scene-card').length,
      diffBtns: document.querySelectorAll('.diff-btn').length,
      title: (document.getElementById('menu-song-title')?.textContent || '').trim(),
      canvas: (() => { const c = document.getElementById('game-canvas'); return c ? { w: c.width, h: c.height } : null; })(),
      renderer: (() => { try { const gl = document.getElementById('game-canvas').getContext('webgl2'); const e = gl && gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : ''; } catch { return ''; } })(),
      attractVisible: !!(p.game.attractGroup && p.game.attractGroup.visible),
    };
  });
  info('渲染后端', boot.renderer || 'webgl2');
  check('使用桌面后端（Rust 本地曲库服务）', boot.mode === 'desktop', `mode=${boot.mode} v${boot.version}`);
  check('内置 4 首演示曲目齐全且带波形数据', ['astral-drift', 'solar-pulse', 'neon-runner', 'emerald-bloom'].every((id) => boot.songs.some((s) => s.id === id)) && boot.songs.every((s) => s.wave >= 32), `${boot.songs.length} 首`);
  check('进入 attract 待机状态（全息棱镜）', boot.state === 'attract' && boot.attractVisible);
  check('主菜单可见 / HUD 隐藏', !boot.menuHidden && boot.hudHidden);
  check('菜单曲库列表与曲库一致', boot.menuItems === boot.songs.length && boot.menuItems >= 4, `${boot.menuItems}/${boot.songs.length}`);
  check('4 张场景卡 + 3 档难度已渲染', boot.sceneCards === 4 && boot.diffBtns === 3, `${boot.sceneCards}/${boot.diffBtns}`);
  check('当前曲目信息已填充', boot.title.length > 0 && boot.title !== '—', boot.title);
  await shot(page, 'menu');

  // ── 2. 主菜单 UI 交互 ──
  section('2. 主菜单 UI 交互（曲目 / 场景 / 难度 / 键盘焦点）');
  await page.click('.scene-card[data-scene="2"]');
  await page.click('.diff-btn[data-diff="hard"]');
  await page.click('#menu-lib-list [data-lib-pick="neon-runner"]');
  await page.waitForTimeout(200);
  const sel = await page.evaluate(() => ({
    scene: __PRISM__.app.sceneIndex, diff: __PRISM__.app.difficulty, song: __PRISM__.app.selectedSongId,
    title: (document.getElementById('menu-song-title')?.textContent || '').trim(),
    sceneOn: document.querySelectorAll('.scene-card.on').length, diffOn: document.querySelector('.diff-btn.on')?.dataset.diff,
  }));
  check('点选曲目/场景/难度生效', sel.scene === 2 && sel.diff === 'hard' && sel.song === 'neon-runner' && sel.sceneOn === 1 && sel.diffOn === 'hard', `${sel.song} · scene=${sel.scene} · ${sel.diff}`);
  check('菜单曲目卡同步刷新', /霓虹/.test(sel.title), sel.title);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(120);
  const navFocus = await page.evaluate(() => document.querySelector('.nav-focus')?.getAttribute('data-action') || document.querySelector('.nav-focus')?.className || '');
  check('键盘方向键驱动菜单焦点', !!navFocus, navFocus);
  await page.click('.diff-btn[data-diff="normal"]');
  await page.waitForTimeout(100);

  // ── 3. 曲库弹窗 ──
  section('3. 曲库管理弹窗');
  await page.click('#menu [data-action="open-library"]');
  const libOpen = await waitFn(page, () => !document.getElementById('modal-library').classList.contains('is-hidden') && document.querySelectorAll('#lib-list .lib-row').length > 0, 4000);
  const lib1 = await page.evaluate(() => ({
    modal: __PRISM__.app.modal, rows: document.querySelectorAll('#lib-list .lib-row').length, songs: __PRISM__.library.songs.length,
    detailId: __PRISM__.app.libDetailId, hasWave: !!document.getElementById('lib-wave-canvas'),
  }));
  check('曲库弹窗打开并渲染全部曲目', libOpen && lib1.modal === 'library' && lib1.rows === lib1.songs && lib1.rows >= 4, `${lib1.rows} 行`);
  await page.click('#lib-list .lib-row:nth-child(2)');
  await page.waitForTimeout(250);
  const lib2 = await page.evaluate(() => ({
    rowId: document.querySelector('#lib-list .lib-row:nth-child(2)')?.dataset.id,
    detailId: __PRISM__.app.libDetailId,
    detailText: (document.getElementById('lib-detail')?.innerText || '').replace(/\s+/g, ' ').slice(0, 90),
  }));
  check('点击曲目行切换详情', lib2.detailId === lib2.rowId && lib2.detailText.length > 0, lib2.detailText);
  // 收藏切换（内置曲目走本地会话收藏）
  const favBefore = await page.evaluate(() => !!__PRISM__.library.get(__PRISM__.app.libDetailId)?.favorite);
  await page.click('#modal-library [data-action="lib-fav"]');
  await page.waitForTimeout(250);
  const favAfter = await page.evaluate(() => !!__PRISM__.library.get(__PRISM__.app.libDetailId)?.favorite);
  check('收藏切换生效', favAfter === !favBefore, `${favBefore} → ${favAfter}`);
  await page.click('#modal-library [data-action="lib-fav"]');
  await page.waitForTimeout(200);
  // 试听（WebAudio 解码播放）
  await page.click('#modal-library [data-action="lib-preview"]');
  const previewOk = await waitFn(page, () => !!__PRISM__.app.previewId, 5000);
  const previewId = await page.evaluate(() => { const id = __PRISM__.app.previewId; return id || ''; });
  check('点击「试听」开始播放当前曲目', previewOk && !!previewId, previewId);
  await page.click('#modal-library [data-action="lib-preview"]');
  await page.waitForTimeout(250);
  const previewStopped = await page.evaluate(() => !__PRISM__.app.previewId);
  check('再次点击停止试听', previewStopped);
  await shot(page, 'library');
  await page.click('#modal-library [data-action="close-modal"]');
  const libClosed = await waitFn(page, () => document.getElementById('modal-library').classList.contains('is-hidden') && !__PRISM__.app.modal, 2500);
  check('关闭曲库弹窗', libClosed);

  // ── 4. 巡演开局 + 键鼠操作 ──
  section('4. 巡演开局 + 键鼠操作');
  await page.click('#menu [data-action="start-tour"]');
  const started = await waitFn(page, () => __PRISM__.game.state === 'playing' && !document.getElementById('hud').classList.contains('is-hidden'), 15000);
  check('点击「开始巡演」进入游玩并显示 HUD', started);
  await page.evaluate(() => __PRISM__.god(true));
  await waitFn(page, () => { const g = __PRISM__.game; return g.player && g.player.invuln <= 0 && g.playerGroup.visible; }, 6000);
  await page.waitForTimeout(120);
  const g1 = await page.evaluate(() => {
    const g = __PRISM__.game;
    return {
      state: g.state, sceneIndex: g.sceneIndex, mode: g.mode, song: g.runConfig?.song?.title || '',
      menuHidden: document.getElementById('menu').classList.contains('is-hidden'),
      attractHidden: g.attractGroup ? !g.attractGroup.visible : true,
      x: g.player.x, y: g.player.y, pv: g.playerGroup.visible, inScene: g.scene3.children.includes(g.playerGroup),
      haloOpacity: g.playerParts?.halo?.material?.opacity ?? -1,
      shots: g.runStats.shots, weapon: g.player.weapon, aim: g.player.aim,
      bulletsOnScreen: g.playerBullets.length, enemies: g.enemies.length,
    };
  });
  check('开局状态正确（场景 2 霓虹矩阵 · 巡演）', g1.state === 'playing' && g1.sceneIndex === 2 && g1.mode === 'tour' && g1.menuHidden, `${g1.song}`);
  check('开局后全息棱镜已隐藏（无误遮挡）', g1.attractHidden === true);
  check('玩家机体在场景中且可见', g1.pv && g1.inScene, `pos=(${Math.round(g1.x)}, ${Math.round(g1.y)}) halo=${g1.haloOpacity.toFixed(2)}`);
  // 玩家附近裁剪图（用于人工核对机体渲染）
  await shot(page, 'player-crop', {
    x: Math.round(VW / 2 + g1.x - 170), y: Math.round(VH / 2 - g1.y - 170), width: 340, height: 340,
  });

  // 键盘移动
  const y0 = g1.y;
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(600);
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(120);
  const y1 = await page.evaluate(() => __PRISM__.game.player.y);
  check('键盘 W 移动（向上）', y1 > y0 + 25, `y ${Math.round(y0)} → ${Math.round(y1)}`);

  // 鼠标瞄准 + 左键射击
  await page.mouse.move(Math.round(VW * 0.7), Math.round(VH * 0.25));
  await page.mouse.down();
  await page.waitForTimeout(1100);
  const fire = await page.evaluate(() => { const g = __PRISM__.game; return { shots: g.runStats.shots, aim: g.player.aim, bullets: g.playerBullets.length }; });
  await shot(page, 'play-neon');
  await page.mouse.up();
  check('鼠标左键射击（产生子弹与射击计数）', fire.shots > g1.shots, `shots ${g1.shots} → ${fire.shots}`);
  check('鼠标瞄准改变机体朝向', Math.abs(fire.aim - g1.aim) > 0.05, `aim ${g1.aim.toFixed(2)} → ${fire.aim.toFixed(2)}`);

  // 切武器 / 冲刺 / 超载
  await page.keyboard.press('Digit2');
  await page.waitForTimeout(200);
  const w2 = await page.evaluate(() => __PRISM__.game.player.weapon);
  check('数字键 2 切换武器', w2 === 1, `weapon=${w2}`);
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(150);
  await page.keyboard.down('Space');
  await page.waitForTimeout(80);
  await page.keyboard.up('Space');
  await page.waitForTimeout(80);
  const dash = await page.evaluate(() => { const d = __PRISM__.game.player.dash; return { cd: d.cd, max: d.max }; });
  check('空格冲刺进入冷却', dash.cd > 0, `cd=${dash.cd.toFixed(2)}`);
  await page.evaluate(() => { __PRISM__.game.player.overdrive = 1; });
  await page.keyboard.down('KeyF');
  await page.waitForTimeout(90);
  await page.keyboard.up('KeyF');
  const odOk = await waitFn(page, () => __PRISM__.game.player.odActive > 0, 2500);
  const od = await page.evaluate(() => __PRISM__.game.player.odActive);
  check('F 键触发超载模式', odOk && od > 0, `odActive=${od.toFixed(2)}`);

  // ── 5. 暂停 / 恢复 ──
  section('5. 暂停与恢复');
  await page.keyboard.press('KeyP');
  const paused = await waitFn(page, () => __PRISM__.game.state === 'paused' && !document.getElementById('overlay-pause').classList.contains('is-hidden'), 2500);
  check('P 键暂停并弹出暂停面板', paused);
  const pauseFocus = await page.evaluate(() => document.querySelector('#overlay-pause .nav-focus')?.getAttribute('data-action') || '');
  check('暂停面板自动聚焦首个按钮', !!pauseFocus, pauseFocus || '(无)');
  await shot(page, 'pause');
  await page.click('#overlay-pause [data-action="resume"]');
  const resumed = await waitFn(page, () => __PRISM__.game.state === 'playing' && document.getElementById('overlay-pause').classList.contains('is-hidden'), 2500);
  check('点击「继续战斗」恢复', resumed);

  // ── 6. Boss 战（巡演内） ──
  section('6. Boss 战（巡演第 3 幕 · NEON HYDRA）');
  await page.evaluate(() => __PRISM__.skipToBoss());
  const bossUp = await waitFn(page, () => { const b = __PRISM__.game.boss; return b && b.active && !b.entering && !b.dying && b.hp > 0; }, 15000);
  const b1 = await page.evaluate(() => {
    const g = __PRISM__.game; const b = g.boss;
    return b ? { name: b.def.name, en: b.def.en, hp: b.hp, maxHp: b.maxHp, phase: b.phase, ebullets: g.enemyBullets.length, state: g.state } : null;
  });
  check('跳过前奏后 Boss 登场', bossUp && !!b1, b1 ? `${b1.name} / ${b1.en} hp=${Math.round(b1.hp)}/${Math.round(b1.maxHp)}` : '无 Boss');
  // 让 Boss 开火展示弹幕
  await page.mouse.move(Math.round(VW * 0.5), Math.round(VH * 0.15));
  await page.mouse.down();
  await page.waitForTimeout(4200);
  const b2 = await page.evaluate(() => { const g = __PRISM__.game; const b = g.boss; return { ebullets: g.enemyBullets.length, beams: g.activeBeams.length, phase: b?.phase, hp: b?.hp, shots: g.runStats.shots }; });
  await shot(page, 'boss-neon');
  await page.mouse.up();
  info('Boss 战况', `阶段=${b2.phase} 敌弹=${b2.ebullets} 光柱=${b2.beams} 玩家已射击 ${b2.shots} 发`);
  // 掉血 + 阶段推进
  const dmg = await page.evaluate(() => { const g = __PRISM__.game; const b = g.boss; const before = b.hp; __PRISM__.damageBoss(b.maxHp * 0.42); return { before, after: g.boss.hp, maxHp: b.maxHp }; });
  await page.waitForTimeout(400);
  const phaseInfo = await page.evaluate(() => { const b = __PRISM__.game.boss; return { hp: b.hp, phase: b.phase, dying: b.dying }; });
  check('damageBoss 造成伤害', phaseInfo.hp < dmg.before - dmg.maxHp * 0.3, `${Math.round(dmg.before)} → ${Math.round(phaseInfo.hp)}`);
  check('Boss 血量跨过阈值进入下一阶段', phaseInfo.phase >= 2, `phase=${phaseInfo.phase}`);
  await page.waitForTimeout(1600);
  await shot(page, 'boss-neon-p2');
  // 击杀 → 转场 → 下一场景
  await page.evaluate(() => __PRISM__.killBoss());
  await page.waitForTimeout(900);
  const dying = await page.evaluate(() => ({ dying: __PRISM__.game.boss?.dying, state: __PRISM__.game.state, ts: __PRISM__.game.timeScale }));
  check('killBoss 触发 Boss 死亡演出（慢动作）', dying.dying === true || dying.state !== 'playing', `state=${dying.state} timeScale=${dying.ts}`);
  await shot(page, 'boss-dying');
  const inTrans = await waitFn(page, () => __PRISM__.game.state === 'transition', 12000);
  if (inTrans) {
    await page.waitForTimeout(450);
    await shot(page, 'transition');
  }
  check('Boss 击破后进入幕间转场', inTrans);
  const nextStage = await waitFn(page, () => __PRISM__.game.state === 'playing' && __PRISM__.game.sceneIndex === 3, 12000);
  const g3 = await page.evaluate(() => ({ scene: __PRISM__.game.sceneIndex, state: __PRISM__.game.state, stages: __PRISM__.game.stagesCleared, name: __PRISM__.game.scene?.name }));
  check('转场结束进入第 4 幕「翡翠幻境」', nextStage && g3.scene === 3 && g3.stages >= 1, `scene=${g3.scene} ${g3.name} 已通关 ${g3.stages} 幕`);
  await page.waitForTimeout(2500);
  await shot(page, 'play-emerald');

  // 暂停 → 返回主菜单
  await page.keyboard.press('Escape');
  await waitFn(page, () => __PRISM__.game.state === 'paused', 2500);
  await page.click('#overlay-pause [data-action="to-menu"]');
  const backMenu = await waitFn(page, () => __PRISM__.game.state === 'attract' && !document.getElementById('menu').classList.contains('is-hidden') && document.getElementById('hud').classList.contains('is-hidden'), 4000);
  check('暂停面板「返回主菜单」回到待机菜单', backMenu);

  // ── 7. 直击 Boss 模式：Boss 战 → 胜利结算 ──
  section('7. 直击 Boss 模式 → 胜利结算');
  await page.click('.scene-card[data-scene="0"]');
  await page.click('.diff-btn[data-diff="normal"]');
  await page.click('#menu-lib-list [data-lib-pick="astral-drift"]');
  await page.waitForTimeout(200);
  await page.click('#menu [data-action="start-boss"]');
  const bossStart = await waitFn(page, () => __PRISM__.game.state === 'playing' && __PRISM__.game.mode === 'boss', 15000);
  check('点击「直击首领」以 Boss 模式开局', bossStart);
  await page.evaluate(() => { __PRISM__.god(true); __PRISM__.skipToBoss(); });
  const bossUp2 = await waitFn(page, () => { const b = __PRISM__.game.boss; return b && b.active && !b.entering && !b.dying && b.hp > 0; }, 15000);
  await page.waitForTimeout(2600);
  await shot(page, 'boss-astral');
  check('星环回廊 Boss 登场', bossUp2);
  await page.evaluate(() => __PRISM__.killBoss());
  const victory = await waitFn(page, () => __PRISM__.game.state === 'victory' && !document.getElementById('overlay-result').classList.contains('is-hidden'), 15000);
  const res = await page.evaluate(() => ({
    title: (document.getElementById('res-title')?.textContent || '').trim(),
    kicker: (document.getElementById('res-kicker')?.textContent || '').trim(),
    rank: (document.getElementById('res-rank')?.textContent || '').trim(),
    score: (document.getElementById('res-score')?.textContent || '').trim(),
    stages: (document.getElementById('res-stages')?.textContent || '').trim(),
    win: document.querySelector('#overlay-result .dialog')?.classList.contains('win'),
    overlay: __PRISM__.app.overlay,
  }));
  await page.waitForTimeout(600);
  await shot(page, 'result-victory');
  check('直击 Boss 胜利后弹出结算面板', victory && res.overlay === 'result' && res.title === '首领击破' && res.win === true, `${res.kicker} · ${res.title} · 评级 ${res.rank} · 分数 ${res.score} · ${res.stages}`);
  await page.click('#overlay-result [data-action="to-menu"]');
  const backMenu2 = await waitFn(page, () => __PRISM__.game.state === 'attract' && !document.getElementById('menu').classList.contains('is-hidden'), 4000);
  check('结算面板「返回主菜单」', backMenu2);

  // ── 8. 阵亡结算 + 重开 ──
  section('8. 阵亡结算与重新开始');
  await page.click('#menu [data-action="start-tour"]');
  const start3 = await waitFn(page, () => __PRISM__.game.state === 'playing', 15000);
  await page.waitForTimeout(900);
  await page.evaluate(() => { const g = __PRISM__.game; __PRISM__.god(false); g.player.invuln = 0; g.player.hp = 1; g.hitPlayer(50, 0, -20); });
  const dyingPlayer = await waitFn(page, () => __PRISM__.game.state === 'dying' || __PRISM__.game.state === 'gameover', 2500);
  check('玩家 HP 归零进入阵亡演出', dyingPlayer);
  const defeat = await waitFn(page, () => __PRISM__.game.state === 'gameover' && !document.getElementById('overlay-result').classList.contains('is-hidden'), 8000);
  const resDef = await page.evaluate(() => ({ title: (document.getElementById('res-title')?.textContent || '').trim(), kicker: (document.getElementById('res-kicker')?.textContent || '').trim(), win: document.querySelector('#overlay-result .dialog')?.classList.contains('win') }));
  await page.waitForTimeout(500);
  await shot(page, 'result-defeat');
  check('阵亡后弹出失败结算', defeat && resDef.title === '星海陨落' && resDef.win === false, `${resDef.kicker} · ${resDef.title}`);
  await page.click('#overlay-result [data-action="restart"]');
  const restarted = await waitFn(page, () => __PRISM__.game.state === 'playing' && document.getElementById('overlay-result').classList.contains('is-hidden'), 12000);
  const gRestart = await page.evaluate(() => ({ hp: __PRISM__.game.player.hp, scene: __PRISM__.game.sceneIndex, score: __PRISM__.game.score }));
  check('「再来一局」重新开局（满血 / 场景重置）', restarted && gRestart.hp >= 100 && gRestart.scene === 0, `hp=${gRestart.hp} scene=${gRestart.scene}`);
  await page.keyboard.press('Escape');
  await waitFn(page, () => __PRISM__.game.state === 'paused', 2500);
  await page.click('#overlay-pause [data-action="to-menu"]');
  await waitFn(page, () => __PRISM__.game.state === 'attract', 4000);

  // ── 9. 其它场景截图（供 README） ──
  section('9. 其余场景巡览截图');
  for (const [idx, id] of [[0, 'astral'], [1, 'solar']]) {
    await page.evaluate(([i, sid]) => { __PRISM__.setScene(i); __PRISM__.select(sid); }, [idx, id]);
    await page.waitForTimeout(250);
    await page.click('#menu [data-action="start-tour"]');
    const pk = await waitFn(page, (i) => __PRISM__.game.state === 'playing' && __PRISM__.game.sceneIndex === i, 15000, idx);
    await page.evaluate(() => { __PRISM__.god(true); __PRISM__.skipToBoss(); });
    await waitFn(page, () => { const b = __PRISM__.game.boss; return b && b.active && !b.entering && b.hp > 0; }, 15000);
    await page.waitForTimeout(3200);
    await shot(page, `boss-${id}`);
    check(`场景 ${idx + 1} 开局 + Boss 正常渲染`, pk);
    await page.keyboard.press('Escape');
    await waitFn(page, () => __PRISM__.game.state === 'paused', 2500);
    await page.click('#overlay-pause [data-action="to-menu"]');
    await waitFn(page, () => __PRISM__.game.state === 'attract', 4000);
  }

  // 全程控制台错误
  check('桌面全流程无 console/page 错误', logs.length === 0, logs.slice(0, 4).join(' | '));
  await page.close();
}

// ═════════════════════════ 套件 2：手柄（假手柄注入） ═════════════════════════
async function suiteGamepad(ctx) {
  const logs = [];
  const page = await newPage(ctx, '?desktop=1', logs, 'gamepad', FAKE_PAD_SCRIPT);
  section('10. 手柄控制器（Xbox 布局 · 全流程）');
  await page.waitForTimeout(700);
  const pad0 = await page.evaluate(() => ({
    connected: __PRISM__.input.gamepad.connected, name: __PRISM__.input.gamepad.name,
    chipOn: document.getElementById('gp-chip').classList.contains('on'),
    chipName: (document.getElementById('gp-name')?.textContent || '').trim(),
  }));
  check('检测到手柄并显示型号', pad0.connected && /Xbox/i.test(pad0.name) && pad0.chipOn, `${pad0.name} / chip=${pad0.chipName}`);

  // 菜单导航：十字键下 → 获得焦点；A 确认 → 开局
  await page.evaluate(() => window.__padBtn(13, 1));
  await page.waitForTimeout(160);
  await page.evaluate(() => window.__padBtn(13, 0));
  await page.waitForTimeout(160);
  const nav1 = await page.evaluate(() => document.querySelector('.nav-focus')?.getAttribute('data-action') || '');
  check('手柄十字键导航菜单焦点', !!nav1, nav1);
  await page.evaluate(() => window.__padBtn(0, 1));
  await page.waitForTimeout(120);
  await page.evaluate(() => window.__padBtn(0, 0));
  const started = await waitFn(page, () => __PRISM__.game.state === 'playing', 12000);
  check('手柄 A 键确认开局', started);
  if (started) {
    await page.evaluate(() => __PRISM__.god(true));
    await page.waitForTimeout(1800);
    // 左摇杆移动
    const p0 = await page.evaluate(() => ({ x: __PRISM__.game.player.x, y: __PRISM__.game.player.y }));
    await page.evaluate(() => window.__padAxes(1, 0.0, 0, 0));
    await page.waitForTimeout(700);
    await page.evaluate(() => window.__padAxes(0, 0, 0, 0));
    await page.waitForTimeout(120);
    const p1 = await page.evaluate(() => ({ x: __PRISM__.game.player.x, y: __PRISM__.game.player.y, lx: __PRISM__.input.gamepad.lx }));
    check('左摇杆移动机体', p1.x > p0.x + 30, `x ${Math.round(p0.x)} → ${Math.round(p1.x)}`);
    // RT 射击 + 右摇杆瞄准
    const s0 = await page.evaluate(() => ({ shots: __PRISM__.game.runStats.shots, aim: __PRISM__.game.player.aim }));
    await page.evaluate(() => { window.__padAxes(0, 0, 0.0, -1); window.__padBtn(7, 1); });
    await page.waitForTimeout(900);
    const s1 = await page.evaluate(() => ({ shots: __PRISM__.game.runStats.shots, aim: __PRISM__.game.player.aim, fire: __PRISM__.input.gamepad.fire }));
    check('RT 扳机射击', s1.shots > s0.shots, `shots ${s0.shots} → ${s1.shots} (fire=${s1.fire})`);
    check('右摇杆瞄准改变朝向', Math.abs(s1.aim - s0.aim) > 0.05, `aim ${s0.aim.toFixed(2)} → ${s1.aim.toFixed(2)}`);
    // RB 切武器
    await page.evaluate(() => window.__padBtn(5, 1));
    await page.waitForTimeout(140);
    await page.evaluate(() => window.__padBtn(5, 0));
    await page.waitForTimeout(160);
    const wAfter = await page.evaluate(() => __PRISM__.game.player.weapon);
    check('RB 切换武器', wAfter === 1, `weapon=${wAfter}`);
    // LT 冲刺
    await page.evaluate(() => window.__padBtn(6, 1));
    await page.waitForTimeout(140);
    await page.evaluate(() => window.__padBtn(6, 0));
    await page.waitForTimeout(100);
    const dash = await page.evaluate(() => __PRISM__.game.player.dash.cd);
    check('LT 冲刺进入冷却', dash > 0, `cd=${dash.toFixed(2)}`);
    // A 键在游戏内也可射击
    const s2 = await page.evaluate(() => __PRISM__.game.runStats.shots);
    await page.evaluate(() => window.__padBtn(0, 1));
    await page.waitForTimeout(600);
    await page.evaluate(() => window.__padBtn(0, 0));
    const s3 = await page.evaluate(() => __PRISM__.game.runStats.shots);
    check('A 键在游戏内替代射击', s3 > s2, `shots ${s2} → ${s3}`);
    // START 暂停 / 恢复
    await page.evaluate(() => window.__padBtn(9, 1));
    await page.waitForTimeout(160);
    await page.evaluate(() => window.__padBtn(9, 0));
    const paused = await waitFn(page, () => __PRISM__.game.state === 'paused', 2500);
    check('START 键暂停', paused);
    await page.waitForTimeout(200);
    await page.evaluate(() => window.__padBtn(9, 1));
    await page.waitForTimeout(160);
    await page.evaluate(() => window.__padBtn(9, 0));
    const resumed = await waitFn(page, () => __PRISM__.game.state === 'playing', 2500);
    check('START 键恢复战斗', resumed);
    // 震动反馈（开火/受击时调用 vibrationActuator.playEffect）
    const rumble = await page.evaluate(() => window.__rumbleCalls || 0);
    check('手柄震动反馈被调用', rumble > 0, `rumbleCalls=${rumble}`);
    await shot(page, 'play-gamepad');
    // 结束本局
    await page.keyboard.press('Escape');
    await waitFn(page, () => __PRISM__.game.state === 'paused', 2500);
    await page.evaluate(() => window.__padBtn(1, 1));
    await page.waitForTimeout(140);
    await page.evaluate(() => window.__padBtn(1, 0));
    await waitFn(page, () => __PRISM__.game.state === 'playing', 2500);
  }
  check('手柄测试无 console/page 错误', logs.length === 0, logs.slice(0, 4).join(' | '));
  await page.close();
}

// ═════════════════════════ 套件 3：Web 模式回退（IndexedDB 曲库） ═════════════════════════
async function suiteWeb(ctx) {
  const logs = [];
  const page = await newPage(ctx, '?web=1', logs, 'web');
  section('11. Web 模式（IndexedDB 上传 / 重命名 / 收藏 / 删除 / 开局）');
  await page.waitForTimeout(900);
  const w0 = await page.evaluate(() => ({ mode: __PRISM__.library.mode, songs: __PRISM__.library.songs.map((s) => ({ id: s.id, source: s.source })) }));
  check('web=1 强制进入 IndexedDB 网页模式', w0.mode === 'web', `mode=${w0.mode} 曲目=${w0.songs.length}`);

  // 打开曲库并上传本地音频文件
  await page.click('#menu [data-action="open-library"]');
  await waitFn(page, () => !document.getElementById('modal-library').classList.contains('is-hidden'), 3000);
  const before = w0.songs.length;
  const sample = path.join(root, 'public', 'music', 'neon_runner.wav');
  await page.setInputFiles('#lib-file-input', sample);
  const imported = await waitFn(page, (n) => __PRISM__.library.songs.length > n, 30000, before);
  await page.waitForTimeout(600);
  const w1 = await page.evaluate(() => {
    const songs = __PRISM__.library.songs;
    const s = songs[songs.length - 1];
    return { count: songs.length, last: s ? { id: s.id, title: s.title, source: s.source, bpm: s.bpm, dur: s.duration, wave: s.wave?.length || 0, format: s.format } : null, rows: document.querySelectorAll('#lib-list .lib-row').length };
  });
  check('上传 WAV 音频 → 解码分析并入库（IndexedDB）', imported && w1.count === before + 1 && w1.last && w1.last.source === 'user', w1.last ? `${w1.last.title} · ${Math.round(w1.last.bpm)} BPM · ${w1.last.dur?.toFixed(1)}s · wave=${w1.last.wave}` : '');
  check('新曲目出现在曲库列表中', w1.rows === w1.count, `${w1.rows} 行`);
  await shot(page, 'library-web');

  // 选中新曲 → 重命名
  await page.evaluate(() => { const s = __PRISM__.library.songs[__PRISM__.library.songs.length - 1]; __PRISM__.app.libDetailId = s.id; });
  await page.click('#lib-list .lib-row:last-child');
  await page.waitForTimeout(250);
  await page.click('#modal-library [data-action="lib-rename"]');
  const promptOpen = await waitFn(page, () => !document.getElementById('modal-prompt').classList.contains('is-hidden'), 2500);
  await page.fill('#prompt-input', '冒烟测试曲');
  await page.click('#modal-prompt [data-action="prompt-ok"]');
  const renamed = await waitFn(page, () => __PRISM__.library.songs.some((s) => s.title === '冒烟测试曲'), 4000);
  check('重命名用户曲目', promptOpen && renamed);
  // 收藏
  const favOld = await page.evaluate(() => !!__PRISM__.library.get(__PRISM__.library.songs[__PRISM__.library.songs.length - 1].id)?.favorite);
  await page.click('#modal-library [data-action="lib-fav"]');
  await page.waitForTimeout(350);
  const favNew = await page.evaluate(() => !!__PRISM__.library.get(__PRISM__.library.songs[__PRISM__.library.songs.length - 1].id)?.favorite);
  check('收藏用户曲目', favNew === !favOld, `${favOld} → ${favNew}`);

  // 选用并开始（用户曲目 → 游玩）
  await page.click('#modal-library [data-action="lib-use"]');
  const playing = await waitFn(page, () => __PRISM__.game.state === 'playing', 15000);
  const g = await page.evaluate(() => ({ title: __PRISM__.game.runConfig?.song?.title || '', url: String(__PRISM__.game.runConfig?.song?.url || '').slice(0, 5), state: __PRISM__.game.state }));
  check('用户上传曲目可直接开局演奏', playing && g.title === '冒烟测试曲' && g.url === 'blob:', `${g.title} · ${g.url}`);
  await page.waitForTimeout(1600);
  await page.keyboard.press('Escape');
  await waitFn(page, () => __PRISM__.game.state === 'paused', 2500);
  await page.click('#overlay-pause [data-action="to-menu"]');
  await waitFn(page, () => __PRISM__.game.state === 'attract', 4000);

  // 删除用户曲目
  await page.click('#menu [data-action="open-library"]');
  await waitFn(page, () => !document.getElementById('modal-library').classList.contains('is-hidden'), 3000);
  await page.click('#lib-list .lib-row:last-child');
  await page.waitForTimeout(250);
  await page.click('#modal-library [data-action="lib-delete"]');
  const confirmOpen = await waitFn(page, () => !document.getElementById('modal-confirm').classList.contains('is-hidden'), 2500);
  await page.click('#modal-confirm [data-action="confirm-yes"]');
  const deleted = await waitFn(page, (n) => __PRISM__.library.songs.length === n, 5000, before);
  check('删除用户曲目（带二次确认）', confirmOpen && deleted);
  await page.click('#modal-library [data-action="close-modal"]');
  await page.waitForTimeout(300);
  check('Web 模式无 console/page 错误', logs.length === 0, logs.slice(0, 4).join(' | '));
  await page.close();
}

// ═════════════════════════ 主入口 ═════════════════════════
const pw = loadPlaywright();
if (!pw) {
  console.error('未找到 playwright-core，请先在项目根目录执行 npm install。');
  process.exit(2);
}
const browserPath = findBrowser();
if (!browserPath) {
  console.error('未找到 Edge / Chrome，可通过环境变量 BROWSER_PATH 指定。');
  process.exit(2);
}
const gpu = process.env.GPU !== '0';
const profileDir = path.join(tmpDir, 'smoke-profile');
fs.rmSync(profileDir, { recursive: true, force: true });
const startedAt = Date.now();
console.log(`PRISM RUSH 冒烟测试 · 目标 ${baseUrl} · 浏览器 ${path.basename(browserPath)} · GPU=${gpu || 'swiftshader'}`);
const ctx = await pw.chromium.launchPersistentContext(profileDir, {
  executablePath: browserPath,
  headless: process.env.HEADFUL === '1' ? false : true,
  viewport: { width: 1600, height: 960 },
  deviceScaleFactor: 1,
  args: [
    ...(gpu ? ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-gpu-rasterization', '--use-angle=d3d11', '--disable-software-rasterizer'] : ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader']),
    '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--force-device-scale-factor=1', '--force-color-profile=srgb', '--mute-audio',
  ],
});
ctx.setDefaultTimeout(10000);
let crash = null;
try {
  if (!only || only === 'desktop') await suiteDesktop(ctx);
  if (!only || only === 'gamepad') await suiteGamepad(ctx);
  if (!only || only === 'web') await suiteWeb(ctx);
} catch (err) {
  crash = err;
  check('测试流程未中断', false, err && err.message ? err.message : String(err));
}
await ctx.close().catch(() => {});

const passed = results.filter((r) => r.ok && !r.note).length;
const totalChecked = results.filter((r) => !r.note).length;
console.log(`\n════════ 冒烟测试结果：${passed}/${totalChecked} 通过，${failed} 失败 · 用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s ════════`);
const reportPath = path.join(root, 'docs', 'smoke-report.json');
try {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({ at: new Date().toISOString(), baseUrl, passed, total: totalChecked, failed, crash: crash ? String(crash.message || crash) : null, results }, null, 2));
  console.log('报告：' + reportPath);
} catch { /* 报告写入失败不影响退出码 */ }
process.exit(failed ? 1 : 0);