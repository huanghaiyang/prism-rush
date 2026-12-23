// 启动 PRISM RUSH 桌面成品：优先根目录 prism-rush.exe，其次 native/target/release 产物；
// 若尚未构建（找不到 release exe），自动回退到开发模式（scripts/dev.mjs：构建前端 + debug 原生壳并启动）。
// 用法：npm start [-- --serve]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exeName = process.platform === 'win32' ? 'prism-rush.exe' : 'prism-rush';
const passArgs = process.argv.slice(2);

const candidates = [
  path.join(root, exeName),
  path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'native', 'target'), 'release', exeName),
];
const exe = candidates.find((p) => fs.existsSync(p));

if (!exe) {
  console.log('\x1b[33m[launch]\x1b[0m 未找到已构建的 release 成品，自动进入开发模式（npm run dev）…');
  console.log('\x1b[33m[launch]\x1b[0m 提示：正式构建请运行 npm run build（前端 + release 原生壳，约 1~3 分钟）');
  const dev = spawn(process.execPath, [path.join(root, 'scripts', 'dev.mjs')], { cwd: root, stdio: 'inherit' });
  dev.on('exit', (code) => process.exit(code ?? 0));
} else {
  console.log(`\x1b[36m[launch]\x1b[0m 启动 PRISM RUSH · 棱镜狂潮 → ${exe}`);
  console.log('\x1b[36m[launch]\x1b[0m 数据目录：' + (process.env.PRISM_DATA_DIR || path.join(root, 'data')));
  console.log('\x1b[36m[launch]\x1b[0m 关闭「音乐中枢」窗口即可退出；游戏窗口由独立浏览器配置目录承载。');
  const child = spawn(exe, passArgs, { cwd: root, stdio: 'ignore', detached: process.platform !== 'win32' });
  child.on('error', (e) => {
    console.error(`\x1b[31m[launch]\x1b[0m 启动失败：${e.message}`);
    process.exit(1);
  });
  if (process.platform === 'win32') {
    // Windows：等子进程结束（Ctrl+C 不会连带杀掉 GUI），保持 npm start 生命周期直观
    child.on('exit', (code) => process.exit(code ?? 0));
  } else {
    child.unref();
    process.exit(0);
  }
}