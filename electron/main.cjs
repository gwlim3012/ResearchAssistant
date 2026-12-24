// 데스크톱 앱: 안에서 로컬 서버를 띄우고 그 화면을 창에 보여 준다.
const { app, BrowserWindow, shell, dialog, Menu } = require('electron');
const path = require('node:path');
const net = require('node:net');
const { pathToFileURL } = require('node:url');

if (!app.requestSingleInstanceLock()) app.quit();

const free = (port) => new Promise((ok) => {
  const s = net.createServer();
  s.once('error', () => ok(false));
  s.listen(port, '127.0.0.1', () => s.close(() => ok(true)));
});
async function pickPort() {
  // 브라우저 저장값(사이드바 너비 등)을 지키려고 되도록 같은 포트를 쓴다.
  for (const p of [4870, 4880, 4890, 48700, 48710]) if (await free(p)) return p;
  return new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
}

let win;
async function start() {
  const port = await pickPort();
  process.env.PORT = String(port);
  const ready = new Promise((ok, no) => { globalThis.__rwServerReady = ok; globalThis.__rwServerError = no; });
  await import(pathToFileURL(path.join(__dirname, '..', 'build', 'index.mjs')).href);
  await ready;
  const origin = `http://localhost:${port}`;
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#f2f4f7',
    title: 'Workspace', icon: path.join(__dirname, 'icon.png'), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  // 바깥 링크는 기본 브라우저로 연다.
  const external = (url) => { if (/^https?:/.test(url) && !url.startsWith(origin)) { shell.openExternal(url); return true; } return false; };
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (external(url)) e.preventDefault(); });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) { win.reload(); e.preventDefault(); }
    if (input.key === 'F12') win.webContents.toggleDevTools();
    if (input.key === 'F11') win.setFullScreen(!win.isFullScreen());
  });
  // 창을 닫을 때: 화면에 남은 저장(노트·캔버스)이 끝날 때까지 최대 3초 기다린 뒤 닫는다.
  let closing = false;
  win.on('close', (e) => {
    if (closing) return;
    e.preventDefault();
    closing = true;
    const done = () => { if (!win.isDestroyed()) win.destroy(); };
    Promise.race([
      win.webContents.executeJavaScript('window.__rwFlush ? window.__rwFlush().then(() => true) : true', true),
      new Promise((ok) => setTimeout(ok, 3000)),
    ]).then(done, done);
  });
  await win.loadURL(origin);
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(start).catch((e) => { dialog.showErrorBox('Workspace', 'Could not start.\n\n' + (e && e.message || e)); app.quit(); });
