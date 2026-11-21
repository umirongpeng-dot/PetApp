const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// 开发启动器：优先用安装目录里的 桌宠.exe（本项目就是它的 resources/app）
const root = path.resolve(__dirname, '..');
const candidates = [
  process.env.ELECTRON_PATH,
  path.resolve(root, '..', '..', '桌宠.exe'), // D:\PetApp\resources\app → D:\PetApp\桌宠.exe
  path.resolve(root, '..', '..', 'electron.exe'),
  'C:\\Users\\Administrator\\.dsh\\electron\\electron.exe',
  path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
  path.join(root, 'node_modules', '.bin', 'electron.cmd'),
].filter(Boolean);

const electron = candidates.find((p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
});

if (!electron) {
  console.error('找不到 Electron。请设置环境变量 ELECTRON_PATH 指向 electron.exe / 桌宠.exe。');
  process.exit(1);
}

const env = { ...process.env };
// 关键：某些宿主环境会注入 ELECTRON_RUN_AS_NODE，exe 会退化成 Node 跑 main.js，
// 表现是"双击没反应 / Cannot find module electron"，必须清掉。
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_NO_ATTACH_CONSOLE;

const child = spawn(electron, [root], { stdio: 'inherit', windowsHide: false, env });
child.on('exit', (code, signal) => process.exit(code === null ? 1 : code));
