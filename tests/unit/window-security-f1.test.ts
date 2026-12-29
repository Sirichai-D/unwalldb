// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMainWindow } from '../../src/main/window';

const made = vi.hoisted(() => ({ options: null as any, openHandler: null as any, handlers: {} as any }));

vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = {
      send: () => {},
      on: (event: string, handler: unknown) => void (made.handlers[event] = handler),
      setWindowOpenHandler: (handler: unknown) => void (made.openHandler = handler),
    };
    constructor(options: unknown) {
      made.options = options;
    }
    on() {}
    once() {}
    loadURL() {}
    loadFile() {}
  },
}));

const indexPath = path.resolve(__dirname, '../../src/renderer/index.html');
const DEV_URL = 'http://localhost:5173/';

/** True when the will-navigate handler stops a navigation to `url` */
function blocked(url: string): boolean {
  const event = { preventDefault: vi.fn() };
  made.handlers['will-navigate'](event, url);
  return event.preventDefault.mock.calls.length > 0;
}

function open(devUrl = '') {
  made.handlers = {};
  made.openHandler = null;
  vi.stubEnv('VITE_DEV_SERVER_URL', devUrl);
  createMainWindow();
}

describe('main window hardening', () => {
  afterEach(() => void vi.unstubAllEnvs());

  it('runs the renderer sandboxed', () => {
    open();
    expect(made.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    });
  });

  it('refuses new windows', () => {
    open();
    expect(made.openHandler({ url: 'https://example.com' })).toEqual({ action: 'deny' });
  });

  it('lets the built page reload but not navigate elsewhere', () => {
    open();
    const own = pathToFileURL(indexPath).href;
    expect(blocked(own)).toBe(false);
    expect(blocked(`${own}#x`)).toBe(false);
    expect(blocked(new URL('other.html', own).href)).toBe(true);
    expect(blocked('https://example.com/')).toBe(true);
  });

  it('lets the dev server page reload but not a lookalike address', () => {
    open(DEV_URL);
    // the dev server serves the project folder: the page is not at "/", which is a 404
    const page = `${DEV_URL}src/renderer/index.html`;
    expect(blocked(page)).toBe(false);
    expect(blocked(`${page}#x`)).toBe(false);
    expect(blocked(DEV_URL)).toBe(true);
    expect(blocked('http://localhost:5173@evil.example/')).toBe(true);
    expect(blocked('https://example.com/')).toBe(true);
    expect(blocked(pathToFileURL(indexPath).href)).toBe(true);
  });

  it('allows no inline script in the CSP, inline styles stay', () => {
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(fs.readFileSync(indexPath, 'utf-8'))![1];
    expect(csp).toMatch(/script-src 'self';/);
    expect(csp).toMatch(/style-src 'self' 'unsafe-inline'/);
  });
});
