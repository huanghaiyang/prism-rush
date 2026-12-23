// 构建 Rust 原生壳（CPUI「音乐中枢」+ 曲库/分析服务，编译期把 dist/ 整个内嵌进 exe）。
// 用法：npm run build:native [-- --debug] [-- --skip-web]
//   --debug     构建 debug 版（产物在 native/target/debug/，不复制到根目录）
//   --skip-web  跳过「dist 不存在时自动构建前端」的检查
// 默认（release）：编译完成后把 exe 复制到项目根目录 prism-rush.exe，并生成「PRISM RUSH.bat」双击启动器。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nativeDir = path.join(root, 'native');
const tmpDir = path.join(root, '.tmp');
const rawArgs = new Set(process.argv.slice(2));
const debug = rawArgs.has('--debug');
const skipWeb = rawArgs.has('--skip-web');
const profile = debug ? 'debug' : 'release';
const exeName = process.platform === 'win32' ? 'prism-rush.exe' : 'prism-rush';
const targetDir = process.env.CARGO_TARGET_DIR || path.join(nativeDir, 'target');

function log(msg) { console.log(`\x1b[36m[build-native]\x1b[0m ${msg}`); }
function fail(msg) { console.error(`\x1b[31m[build-native] ${msg}\x1b[0m`); process.exit(1); }

fs.mkdirSync(tmpDir, { recursive: true });

// 1) 前端产物检查：dist/index.html 必须存在（rust-embed 在编译期读取 ../dist/）
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  if (skipWeb) fail('缺少 dist/index.html，请先执行 npm run build:web');
  log('未找到 dist/index.html，先构建前端（vite build）…');
  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) fail('未安装依赖，请先执行 npm install');
  const r = spawnSync(process.execPath, [viteBin, 'build'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) fail('前端构建失败');
}

// 2) 找到 cargo：环境变量 CARGO → PATH → ~/.cargo/bin/cargo(.exe)
function findCargo() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const cands = [process.env.CARGO, home && path.join(home, '.cargo', 'bin', exeName.replace('prism-rush', 'cargo'))].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return process.platform === 'win32' ? 'cargo.exe' : 'cargo';
}

const env = { ...process.env };
// 与项目约定保持一致：临时文件写进项目 .tmp（不污染 C 盘）；依赖缓存优先复用项目内 .cache/cargo
env.TEMP = tmpDir;
env.TMP = tmpDir;
if (!env.CARGO_HOME && fs.existsSync(path.join(root, '.cache', 'cargo', 'registry'))) {
  env.CARGO_HOME = path.join(root, '.cache', 'cargo');
}
const cargo = findCargo();
log(`cargo: ${cargo}`);
log(`构建 profile=${profile}${debug ? '' : '（lto thin + strip + panic abort，首次约 1~3 分钟）'} …`);

// 3) cargo build
const t0 = Date.now();
const r = spawnSync(cargo, ['build', ...(debug ? [] : ['--release'])], {
  cwd: nativeDir,
  env,
  stdio: 'inherit',
});
if (r.error) fail(`无法执行 cargo：${r.error.message}`);
if (r.status !== 0) fail(`cargo build 失败（退出码 ${r.status}）`);

const builtExe = path.join(targetDir, profile, exeName);
if (!fs.existsSync(builtExe)) fail(`未找到构建产物：${builtExe}`);
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
log(`编译完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s · ${builtExe}（${mb(fs.statSync(builtExe).size)}）`);

if (debug) {
  log('debug 版不复制到根目录：可直接运行 npm run dev，或手动启动 native/target/debug/' + exeName);
  process.exit(0);
}

// 4) 复制成品到项目根目录，并生成 Windows 双击启动器
const outExe = path.join(root, exeName);
try {
  fs.copyFileSync(builtExe, outExe);
} catch (e) {
  fail(`复制 exe 失败（若 prism-rush.exe 正在运行请先关闭它）：${e.message}`);
}
log(`已输出：${outExe}（${mb(fs.statSync(outExe).size)}）`);

if (process.platform === 'win32') {
  const bat = path.join(root, 'PRISM RUSH.bat');
  const content = [
    '@echo off',
    'rem PRISM RUSH · 棱镜狂潮 —— 双击启动 CPUI「音乐中枢」',
    'cd /d "%~dp0"',
    'start "" "%~dp0prism-rush.exe"',
    '',
  ].join('\r\n');
  fs.writeFileSync(bat, content, 'ascii');
  log(`已生成启动器：${bat}`);
}
log('完成。运行 npm start 或双击根目录的 prism-rush.exe / PRISM RUSH.bat 即可开始。');