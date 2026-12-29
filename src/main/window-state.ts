import fs from 'fs';

// The main window's size, position and maximized state, kept between runs in <userData>/window-state.json.
// Only geometry is stored: no tab or SQL text.

export interface WindowState {
  x: number;
  y: number;
  width: number;
  height: number;
  isMaximized: boolean;
}

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_WIDTH = 960;
export const MIN_HEIGHT = 600;
// how much of the title bar must be on a screen for the saved position to be kept
const VISIBLE_W = 120;
const VISIBLE_H = 40;

export function readWindowState(file: string): WindowState | undefined {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    const nums = [s?.x, s?.y, s?.width, s?.height];
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
    return { x: s.x, y: s.y, width: s.width, height: s.height, isMaximized: s.isMaximized === true };
  } catch {
    return undefined; // missing or damaged: the default size is used
  }
}

export function writeWindowState(file: string, state: WindowState): void {
  try {
    fs.writeFileSync(file, JSON.stringify(state));
  } catch {
    // not worth failing over: next start uses the default size
  }
}

/**
 * The saved bounds when their top edge is still on one of the screens' work areas, shrunk to fit that area;
 * undefined when the screen they were on is gone (the window then opens centred at the default size).
 */
export function fitToScreens(state: WindowState, workAreas: Area[]): WindowState | undefined {
  const area = workAreas.find(
    (a) =>
      Math.min(state.x + state.width, a.x + a.width) - Math.max(state.x, a.x) >= VISIBLE_W &&
      Math.min(state.y + VISIBLE_H, a.y + a.height) - Math.max(state.y, a.y) >= VISIBLE_H
  );
  if (!area) return undefined;
  const width = Math.max(MIN_WIDTH, Math.min(state.width, area.width));
  const height = Math.max(MIN_HEIGHT, Math.min(state.height, area.height));
  return {
    x: Math.max(area.x, Math.min(state.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(state.y, area.y + area.height - height)),
    width,
    height,
    isMaximized: state.isMaximized,
  };
}
