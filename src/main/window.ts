import { BrowserWindow, screen } from 'electron';
import path from 'path';
import fs from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { IPC_CHANNELS } from '../shared/channels';
import { MIN_HEIGHT, MIN_WIDTH, fitToScreens, readWindowState, writeWindowState } from './window-state';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * stateFile: where the window's size and position are kept between runs (left out in tests);
 * backgroundColor: what shows before the page paints, the opening theme's window colour
 */
export function createMainWindow(stateFile?: string, backgroundColor = '#202020'): BrowserWindow {
  const preloadCjs = path.join(__dirname, '../preload/index.cjs');
  const preloadJs = path.join(__dirname, '../preload/index.js');
  const preloadPath = fs.existsSync(preloadCjs) ? preloadCjs : preloadJs;

  const saved = stateFile ? readWindowState(stateFile) : undefined;
  const bounds = saved ? fitToScreens(saved, screen.getAllDisplays().map((d) => d.workArea)) : undefined;

  const iconCandidates = [
    path.join(__dirname, '../../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    path.join(__dirname, '../../assets/icon.png'),
  ];
  const windowIcon = iconCandidates.find((p) => fs.existsSync(p));

  const mainWindow = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 800,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    ...(windowIcon ? { icon: windowIcon } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (stateFile) {
    // the normal bounds, so a maximized window comes back to its size from before maximizing
    const save = () => {
      if (mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
      writeWindowState(stateFile, { ...mainWindow.getNormalBounds(), isMaximized: mainWindow.isMaximized() });
    };
    let timer: NodeJS.Timeout | undefined;
    const saveSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(save, 500);
    };
    mainWindow.on('resize', saveSoon);
    mainWindow.on('move', saveSoon);
    mainWindow.on('close', () => {
      clearTimeout(timer);
      save();
    });
  }

  // Track window maximized state changes and broadcast to renderer
  mainWindow.on('maximize', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGE, true);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZE_CHANGE, false);
    }
  });

  // Prevent white flashes: show window only when ready
  mainWindow.once('ready-to-show', () => {
    // maximize() would show the window before its page is ready
    if (bounds?.isMaximized) mainWindow.maximize();
    mainWindow.show();
  });

  // The dev server's root is the project folder, so the page is not at "/"
  const devUrl = process.env.VITE_DEV_SERVER_URL
    ? new URL('src/renderer/index.html', process.env.VITE_DEV_SERVER_URL).href
    : undefined;
  const mainHtml = path.join(__dirname, '../renderer/index.html');
  const nestedHtml = path.join(__dirname, '../renderer/src/renderer/index.html');
  const htmlPath = fs.existsSync(mainHtml) ? mainHtml : nestedHtml;

  // The window only ever shows the app's own page: any other one would get window.unwalldbApi
  const appUrl = new URL(devUrl || pathToFileURL(htmlPath).href).href;
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).href.split('#')[0] !== appUrl) event.preventDefault();
  });

  // Load renderer
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(htmlPath);
  }

  return mainWindow;
}
