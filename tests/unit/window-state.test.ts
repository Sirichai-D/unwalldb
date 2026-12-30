// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fitToScreens, readWindowState, writeWindowState } from '../../src/main/window-state';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-winstate-'));
const file = path.join(dir, 'window-state.json');
afterEach(() => fs.rmSync(file, { force: true }));

const screen1 = { x: 0, y: 0, width: 1920, height: 1040 };
const screen2 = { x: 1920, y: 0, width: 1280, height: 984 };

describe('window state file', () => {
  it('reads back what was written', () => {
    const state = { x: 100, y: 50, width: 1400, height: 900, isMaximized: true };
    writeWindowState(file, state);
    expect(readWindowState(file)).toEqual(state);
  });

  it('gives nothing for a missing or damaged file', () => {
    expect(readWindowState(file)).toBeUndefined();
    fs.writeFileSync(file, '{not json');
    expect(readWindowState(file)).toBeUndefined();
    fs.writeFileSync(file, JSON.stringify({ x: 1, y: 2, width: 'big', height: 3 }));
    expect(readWindowState(file)).toBeUndefined();
  });
});

describe('saved bounds against the screens', () => {
  const state = (x: number, y: number, width = 1400, height = 900) => ({ x, y, width, height, isMaximized: false });

  it('keeps bounds that are on a screen', () => {
    expect(fitToScreens(state(100, 50), [screen1])).toEqual(state(100, 50));
    expect(fitToScreens(state(2000, 40, 1200, 800), [screen1, screen2])).toEqual(state(2000, 40, 1200, 800));
  });

  it('drops bounds whose screen was unplugged', () => {
    expect(fitToScreens(state(2000, 40, 1200, 800), [screen1])).toBeUndefined();
  });

  it('drops bounds whose title bar is off every screen', () => {
    expect(fitToScreens(state(100, -500), [screen1])).toBeUndefined();
  });

  it('shrinks and moves a window bigger than its screen into it, not below the minimum size', () => {
    expect(fitToScreens(state(1500, 10, 1500, 1200), [screen1, screen2])).toEqual(state(420, 0, 1500, 1040));
    expect(fitToScreens(state(10, 10, 400, 300), [screen1])).toEqual(state(10, 10, 960, 600));
  });
});
