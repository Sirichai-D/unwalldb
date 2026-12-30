import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { createElectronMock } from './mocks/electron-mock';

// Global setup for Vitest runner across JSDOM and Node environments

// JSDOM lays nothing out; CodeMirror asks for text rectangles when it measures
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

beforeEach(() => {
  // Clear localStorage before each test
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.clear();
  }

  // Polyfill window.unwalldbApi in JSDOM renderer test environment
  if (typeof window !== 'undefined') {
    (window as any).unwalldbApi = createElectronMock();

    // Polyfill matchMedia for theme detection in JSDOM
    if (!window.matchMedia) {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    }
  }
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
