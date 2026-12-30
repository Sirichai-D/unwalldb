import { useCallback, useEffect, useState } from 'react';

const KEY = 'unwalldb:grid-font-scale';
const EVENT = 'unwalldb:grid-font-scale-changed';
export const GRID_FONT_MIN = 80;
export const GRID_FONT_MAX = 120;
export const GRID_FONT_STEP = 10;

function read(): number {
  const n = Number(window.localStorage?.getItem(KEY));
  return Number.isInteger(n) && n >= GRID_FONT_MIN && n <= GRID_FONT_MAX ? n : 100;
}

/** The Data Grid text size in percent, shared by every open grid and remembered */
export function useGridFontScale(): [number, (percent: number) => void] {
  const [percent, setPercent] = useState(read);
  useEffect(() => {
    const sync = () => setPercent(read());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  const set = useCallback((next: number) => {
    const clamped = Math.min(GRID_FONT_MAX, Math.max(GRID_FONT_MIN, next));
    window.localStorage?.setItem(KEY, String(clamped));
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [percent, set];
}
