/** About UnwallDB: the exact text, Copy Info, and the two places that open it */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { aboutText, osLabel } from '../../src/renderer/components/dialogs/AboutDialog';

const RUNTIME = { electron: '45.3.1', chrome: '150.0.1', node: '24.9.0', platform: 'win32', osVersion: '10.0.26300', arch: 'x64' };
const TEXT = `UnwallDB v9.8.7
Desktop Database Management Client

Created by
Sirichai Duangngoen & Pharadee Pantewan

© 2026 Sirichai Duangngoen, Pharadee Pantewan
License: MIT

Built with
Electron · React · CodeMirror · TanStack Virtual · Lucide
mysql2 · pg · mongodb · ssh2 · Node.js SQLite

Runtime
Electron 45.3.1 · Chromium 150.0.1 · Node.js 24.9.0 · Windows 11 (10.0.26300) x64`;

let writeText: ReturnType<typeof vi.fn>;
const savedClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
beforeEach(() => {
  const { app } = window.unwalldbApi;
  vi.spyOn(app, 'getVersion').mockResolvedValue('9.8.7');
  app.runtime = RUNTIME;
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => {
  vi.restoreAllMocks();
  if (savedClipboard) Object.defineProperty(navigator, 'clipboard', savedClipboard);
  else delete (navigator as any).clipboard;
});

const start = () =>
  act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
const click = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));
const dialog = () => screen.queryByTestId('about-dialog');
const openFromStatusBar = async () => {
  await start();
  await click('status-version-btn');
  expect(dialog()).toBeInTheDocument();
};

describe('About text', () => {
  it('is exactly the agreed text', () => {
    expect(aboutText('9.8.7', RUNTIME)).toBe(TEXT);
  });

  it.each([
    ['win32', '10.0.22000', 'Windows 11 (10.0.22000) x64'],
    ['win32', '10.0.19045', 'Windows 10 (10.0.19045) x64'],
    ['darwin', '15.1', 'macOS 15.1 x64'],
    ['linux', '6.8.0', 'Linux 6.8.0 x64'],
  ])('names the system: %s %s', (platform, osVersion, label) => {
    expect(osLabel({ ...RUNTIME, platform, osVersion })).toBe(label);
  });
});

describe('About dialog', () => {
  it('opens from the version at the far right of the status bar and shows every line', async () => {
    await start();
    const button = screen.getByTestId('status-version-btn');
    expect(button).toHaveTextContent(/^v9\.8\.7$/);
    expect(document.querySelector('.status-bar-right')!.lastElementChild).toBe(button);
    expect(dialog()).toBeNull();
    await click('status-version-btn');
    for (const line of TEXT.split('\n').filter(Boolean)) {
      expect(screen.getByText(line, { selector: '[data-testid="about-dialog"] *' })).toBeInTheDocument();
    }
  });

  it('opens from the command palette and takes the focus', async () => {
    await start();
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'About UnwallDB' } });
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }));
    expect(screen.queryByTestId('command-palette-modal')).toBeNull();
    expect(dialog()).toContainElement(document.activeElement as HTMLElement);
  });

  it('closes with the button and Escape, not with a click outside', async () => {
    await openFromStatusBar();
    fireEvent.click(document.querySelector('.dialog-shell-backdrop')!);
    expect(dialog()).toBeInTheDocument();
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    expect(dialog()).toBeNull();
    await click('status-version-btn');
    await click('about-close-btn');
    expect(dialog()).toBeNull();
  });

  it('Copy Info copies the text and says so', async () => {
    await openFromStatusBar();
    expect(screen.getByTestId('about-copy-btn')).toHaveTextContent('Copy Info');
    await click('about-copy-btn');
    expect(writeText.mock.calls).toEqual([[TEXT]]);
    expect(screen.getByTestId('about-copy-btn')).toHaveTextContent('Copied');
  });

  it('says when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    await openFromStatusBar();
    await click('about-copy-btn');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not copy');
    expect(screen.getByTestId('about-copy-btn')).toHaveTextContent('Copy Info');
  });
});
