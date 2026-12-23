// 通过无头 Edge/Chrome（优先 GPU，可回退 SwiftShader）为 PRISM RUSH 截图，便于视觉回归与 README 素材更新
// 用法：npm run shot -- [tag] [query] [waitMs] [width] [height] [baseUrl]
//   tag     输出文件名片段（产物写到 docs/shots/<tag>.png，可用 OUT 覆盖）
//   query   追加到 URL 的查询串，例如 "?scene=neon&autostart=1"；"menu" 表示无查询
//   waitMs  额外等待毫秒数（默认 3000）
//   EVAL    环境变量：截图前在页面执行的 JS（可用 window.__PRISM__）
//   GPU=0   强制使用 SwiftShader 软件渲染；HEADFUL=1 显示真实窗口
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const tag = args[0] || 'menu';
let query = args[1] ?? '';
if (query === 'menu' || query === 'none') query = '';
const waitMs = Number(args[2] || 3000);
const width = Number(args[3] || 1600);
const height = Number(args[4] || 960);
const baseUrl = args[5] || process.env.PRISM_URL || 'http://127.0.0.1:47820/';

async function loadPlaywright() {
  const tries = [];
  if (process.env.PLAYWRIGHT_CORE) tries.push(path.join(process.env.PLAYWRIGHT_CORE, 'index.mjs'), process.env.PLAYWRIGHT_CORE);
  try {
    return require('playwright-core');
  } catch {
    /* try global / sibling installs */
  }
  for (const p of tries) {
    if (p && fs.existsSync(p)) {
      const mod = await import('file://' + p.replace(/\\/g, '/'));
      return mod.default || mod;
    }
  }
  return null;
}

function findBrowser() {
  const env = process.env;
  const list = [];
  if (process.platform === 'win32') {
    if (env['ProgramFiles(x86)']) list.push(path.join(env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'));
    if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), path.join(env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'));
    if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'), path.join(env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe'));
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return list.find((p) => fs.existsSync(p)) || null;
}

const pw = await loadPlaywright();
if (!pw) {
  console.error('未找到 playwright-core。请执行：npm i -D playwright-core，或设置环境变量 PLAYWRIGHT_CORE 指向已安装目录。');
  process.exit(1);
}
const browserPath = process.env.BROWSER_PATH || findBrowser();
if (!browserPath) {
  console.error('未找到 Edge / Chrome，可通过环境变量 BROWSER_PATH 指定浏览器可执行文件。');
  process.exit(1);
}

const tmpDir = path.join(root, '.tmp');
fs.mkdirSync(tmpDir, { recursive: true });
process.env.TEMP = process.env.TEMP || tmpDir;
process.env.TMP = process.env.TMP || tmpDir;
const profileDir = path.join(tmpDir, `shot-profile-${tag}`);
fs.rmSync(profileDir, { recursive: true, force: true });
const outDir = process.env.OUT_DIR || path.join(root, 'docs', 'shots');
fs.mkdirSync(outDir, { recursive: true });
const outPath = process.env.OUT || path.join(outDir, `${tag}.png`);

const gpu = process.env.GPU !== '0';
const context = await pw.chromium.launchPersistentContext(profileDir, {
  executablePath: browserPath,
  headless: process.env.HEADFUL === '1' ? false : true,
  viewport: { width, height },
  deviceScaleFactor: 1,
  args: [
    ...(gpu
      ? ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-gpu-rasterization', '--use-angle=d3d11', '--disable-software-rasterizer']
      : ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader']),
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--force-color-profile=srgb',
    '--mute-audio',
  ],
});
const page = context.pages()[0] || (await context.newPage());
const logs = [];
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
});

try {
  await page.goto(baseUrl + query, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => !!window.__PRISM__, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(waitMs);
  if (process.env.EVAL) {
    try {
      await page.evaluate(process.env.EVAL);
    } catch (err) {
      logs.push('[eval] ' + (err && err.message ? err.message : String(err)));
    }
    await page.waitForTimeout(Number(process.env.WAIT2 || 900));
  }
  const info = await page.evaluate(() => {
    const p = window.__PRISM__;
    const gl = document.getElementById('game-canvas')?.getContext('webgl2');
    let renderer = '';
    try {
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '';
    } catch { /* ignore */ }
    const hud = (() => { try { return p?.game?.getHud(); } catch { return null; } })();
    return {
      state: p?.game?.state,
      scene: hud?.scene?.id,
      mode: hud?.mode,
      boss: hud?.boss ? { name: hud.boss.en, hp: Math.round(hud.boss.hp), phase: hud.boss.phase, active: hud.boss.active } : null,
      score: hud?.score,
      combo: hud?.combo,
      hp: hud?.hp,
      bullets: hud?.activeBullets,
      enemies: hud?.enemies,
      songs: p?.library?.songs?.length,
      libMode: p?.library?.mode,
      renderer,
    };
  });
  await page.screenshot({ path: outPath, type: 'png' });
  console.log(JSON.stringify(info, null, 2));
  if (logs.length) console.log('LOGS:\n' + logs.slice(0, 25).join('\n'));
  console.log('SHOT: ' + outPath);
} finally {
  await context.close();
}