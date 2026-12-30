import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { render, screen, waitFor } from '@testing-library/react';
import { readThemeMode, writeThemeMode, windowBackground } from '../../src/main/theme-state';
import { ThemeProvider, useTheme } from '../../src/renderer/contexts/ThemeContext';

describe('theme-state file (5.1)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-theme-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the chosen theme between runs', () => {
    const file = path.join(dir, 'theme-state.json');
    expect(readThemeMode(file)).toBeUndefined();
    writeThemeMode(file, 'light');
    expect(readThemeMode(file)).toBe('light');
    writeThemeMode(file, 'system');
    expect(readThemeMode(file)).toBe('system');
  });

  it('ignores a damaged or unknown value', () => {
    const file = path.join(dir, 'theme-state.json');
    fs.writeFileSync(file, '{not json');
    expect(readThemeMode(file)).toBeUndefined();
    fs.writeFileSync(file, JSON.stringify({ theme: 'purple' }));
    expect(readThemeMode(file)).toBeUndefined();
  });

  it('gives the window the background of the theme it opens in', () => {
    expect(windowBackground(true)).toBe('#202020');
    expect(windowBackground(false)).toBe('#f3f3f3');
  });
});

describe('ThemeProvider start-up (5.1)', () => {
  const Probe = () => <span data-testid="theme">{useTheme().theme}</span>;

  afterEach(() => window.localStorage.clear());

  it("does not let main's 'system' replace the theme the user picked, and hands that theme to main", async () => {
    window.localStorage.setItem('unwalldb_theme_preference', 'light');
    (window.unwalldbApi.theme.getTheme as any).mockResolvedValue('system');
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    await waitFor(() => expect(window.unwalldbApi.theme.setTheme).toHaveBeenCalledWith('light'));
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
  });

  it("takes main's saved theme when this page has none", async () => {
    (window.unwalldbApi.theme.getTheme as any).mockResolvedValue('dark');
    render(
      <ThemeProvider defaultTheme="system">
        <Probe />
      </ThemeProvider>
    );
    await waitFor(() => expect(screen.getByTestId('theme')).toHaveTextContent('dark'));
  });
});
