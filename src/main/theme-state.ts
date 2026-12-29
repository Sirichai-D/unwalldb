import fs from 'fs';
import type { ThemeMode } from '../shared/types/electron';

// The theme the user picked (dark / light / system), kept between runs in <userData>/theme-state.json,
// so nativeTheme and the window's first paint match it before the page loads.

export function readThemeMode(file: string): ThemeMode | undefined {
  try {
    const theme = JSON.parse(fs.readFileSync(file, 'utf8'))?.theme;
    return theme === 'dark' || theme === 'light' || theme === 'system' ? theme : undefined;
  } catch {
    return undefined; // missing or damaged: the OS theme is used
  }
}

export function writeThemeMode(file: string, theme: ThemeMode): void {
  try {
    fs.writeFileSync(file, JSON.stringify({ theme }));
  } catch {
    // not worth failing over: next start follows the OS theme
  }
}

/** --fluent-bg-window of each theme, painted before the page loads */
export function windowBackground(dark: boolean): string {
  return dark ? '#202020' : '#f3f3f3';
}
