// 开发模式：构建前端 → 编译 debug 原生壳 → 以 PRISM_STATIC_DIR=dist 启动 CPUI「音乐中枢」。
//   - 前端 dist 改动由 Rust 端实时读盘：改完代码重新 build 后，在游戏窗口按 F5 / 重新出击即可看到新效果；
//   - 加 --watch 时前端改为 `vite build --watch` 持续增量构建（保存即生效）；
//   - 加 --skip-build 直接启动已编译好的 debug exe（不重新 build 前端与 Rust）。
// 用法：npm run dev [-- --watch] [-- --skip-build]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nativeDir = path.join(root, 'native');
const tmpDir = path.join(root, '.tmp');
const args = new Set(process.argv.slice(2));
const watch = args.has('--watch');
const skipBuild = args.has('--skip-build');
const exeName = process.platform === 'win32' ? 'prism-rush.exe' : 'prism-rush';
const debugExe = path.join(process.env.CARGO_TARGET_DIR || path.join(nativeDir, 'target'), 'debug', exeName);
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

function log(msg) { console.log(`\x1b[36m[dev]\x1b[0m ${msg}`); }
function fail(msg) { console.error(`\x1b[31m[dev] ${msg}\x1b[0m`); process.exit(1); }

fs.mkdirSync(tmpDir, { recursive: true });
const env = { ...process.env, TEMP: tmpDir, TMP: tmpDir };
if (!env.CARGO_HOME && fs.existsSync(path.join(root, '.cache', 'cargo', 'registry'))) env.CARGO_HOME = path.join(root, '.cache', 'cargo');

function findCargo() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const cands = [process.env.CARGO, home && path.join(home, '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return process.platform === 'win32' ? 'cargo.exe' : 'cargo';
}

if (!skipBuild) {
  if (!fs.existsSync(viteBin)) fail('未安装依赖，请先执行 npm install');
  const cargo = findCargo();

  if (!watch) {
    // --watch 时前端构建交给下面的 vite build --watch 持续进行
    log('构建前端（vite build）…');
    const web = spawnSync(process.execPath, [viteBin, 'build'], { cwd: root, env, stdio: 'inherit' });
    if (web.status !== 0) fail('前端构建失败');
  }

  log(`编译 Rust 原生壳（debug，cargo=${cargo}）…`);
  const rust = spawnSync(cargo, ['build'], { cwd: nativeDir, env, stdio: 'inherit' });
  if (rust.error) fail(`无法执行 cargo：${rust.error.message}`);
  if (rust.status !== 0) fail('cargo build 失败');
}

if (!fs.existsSync(debugExe)) fail(`未找到 debug 可执行文件：${debugExe}`);

let watcher = null;
if (watch && !skipBuild) {
  log('前端 watch 模式：vite build --watch（保存源码后自动重建 dist）');
  watcher = spawn(process.execPath, [viteBin, 'build', '--watch'], { cwd: root, env: { ...env, FORCE_COLOR: '1' }, stdio: 'inherit' });
}

// 关键：PRISM_STATIC_DIR 让 Rust 从磁盘实时读取 dist/，前端构建产物无需重编译 Rust 即可生效
const childEnv = { ...env, PRISM_STATIC_DIR: path.join(root, 'dist') };
log(`启动 CPUI 音乐中枢（debug）→ ${debugExe}`);
log(`静态资源目录 PRISM_STATIC_DIR=${childEnv.PRISM_STATIC_DIR}`);
log(`数据目录：${process.env.PRISM_DATA_DIR || path.join(root, 'data')}（用户曲目存于 data/library，索引 data/library.json）`);
const child = spawn(debugExe, [], { cwd: root, env: childEnv, stdio: 'inherit' });

function cleanup(code) {
  if (watcher) {
    try { watcher.kill(); } catch { /* 已结束 */ }
  }
  process.exit(code ?? 0);
}
child.on('error', (e) => { cleanup(); fail(`启动失败：${e.message}`); });
child.on('exit', (code) => cleanup(code));
process.on('SIGINT', () => { try { child.kill(); } catch { /* 忽略 */ } cleanup(0); });