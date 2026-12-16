import { createServer, connect, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu } from 'electron';
import { startLocalServer, type LocalServer } from '../../apps/server/src/local/start.js';

/** Puerto fijo para que el navegador interno conserve sus preferencias entre partidas. */
const PORT = 47615;
const LAN_PORT = 8080;

let server: LocalServer | null = null;
let lan: Server | null = null;
let players = 0;

const origin = (): string => `http://127.0.0.1:${String(server?.port)}`;

/** Cada ventana tiene su propia sesión, así dos jugadores pueden usar el mismo equipo. */
function openWindow(): void {
  players += 1;
  const window = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    title: 'ASHENFALL',
    backgroundColor: '#0b0a10',
    webPreferences: { partition: `persist:jugador-${String(players)}` },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin())) event.preventDefault();
  });
  window.on('closed', () => {
    if (BrowserWindow.getAllWindows().length === 0) players = 0;
  });
  void window.loadURL(origin());
}

/** Reenvía un puerto de la red local al servidor, que por defecto solo atiende a este equipo. */
function shareOnNetwork(): void {
  const addresses = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((item) => item.family === 'IPv4' && !item.internal)
    .map((item) => `http://${item.address}:${String(LAN_PORT)}`);
  const show = (): void => {
    void dialog.showMessageBox({
      message: 'Jugar en red local',
      detail: `Quien esté en tu misma red entra desde su navegador en:\n\n${addresses.join('\n') || '(sin conexión de red)'}`,
    });
  };
  if (lan !== null) {
    show();
    return;
  }
  const proxy = createServer((incoming) => {
    const target = connect(server?.port ?? PORT, '127.0.0.1');
    incoming.pipe(target).pipe(incoming);
    incoming.on('error', () => target.destroy());
    target.on('error', () => incoming.destroy());
  });
  proxy.once('error', (error) => {
    lan = null;
    dialog.showErrorBox('No se pudo abrir la red local', error.message);
  });
  proxy.listen(LAN_PORT, '0.0.0.0', show);
  lan = proxy;
}

function buildMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      {
        label: 'Juego',
        submenu: [
          { label: 'Segundo jugador (otra ventana)', accelerator: 'CmdOrCtrl+N', click: openWindow },
          { label: 'Jugar en red local…', click: shareOnNetwork },
          { type: 'separator' },
          { role: process.platform === 'darwin' ? 'close' : 'quit' },
        ],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
    ]),
  );
}

async function start(): Promise<void> {
  const options = { dataDir: join(app.getPath('userData'), 'datos'), clientDir: fileURLToPath(new URL('../../client', import.meta.url)) };
  server = await startLocalServer({ ...options, port: PORT }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') return startLocalServer({ ...options, port: 0 });
    throw error;
  });
  // Comprobación de la integración continua: la app empaquetada arranca, responde y se cierra.
  if (process.env['ASHENFALL_SMOKE'] === '1') {
    const ready = await fetch(`${origin()}/health/ready`);
    const page = await fetch(origin());
    console.log(`SMOKE ${String(ready.status)} ${String(page.status)}`);
    await server.close();
    app.exit(ready.ok && page.ok ? 0 : 1);
    return;
  }
  buildMenu();
  openWindow();
}

// Una sola copia: dos procesos no pueden abrir la misma base de datos.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus());
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (server !== null && BrowserWindow.getAllWindows().length === 0) openWindow();
  });
  let closing = false;
  app.on('before-quit', (event) => {
    if (closing || server === null) return;
    event.preventDefault();
    closing = true;
    lan?.close();
    // La base se cierra limpia antes de salir.
    void server.close().finally(() => app.quit());
  });
  void app.whenReady().then(start).catch((error: unknown) => {
    dialog.showErrorBox('ASHENFALL no pudo iniciar', error instanceof Error ? (error.stack ?? error.message) : String(error));
    app.exit(1);
  });
}
