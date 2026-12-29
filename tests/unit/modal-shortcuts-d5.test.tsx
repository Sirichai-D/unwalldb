// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { thaiCtrl } from '../helpers/thai-key';

describe('D5: shortcuts while a dialog is open', () => {
  let now = 2_000_000;
  const newTab = () => {
    vi.spyOn(Date, 'now').mockReturnValue(++now);
    fireEvent.click(screen.getByTestId('tab-add-button'));
    return `query-${now}`;
  };
  const tabs = () => document.querySelectorAll('[data-testid^="tab-item-"]').length;
  const hidden = (id: string) => screen.getByTestId(`query-tab-${id}`).hasAttribute('inert');
  const press = (key: string) => fireEvent.keyDown(document.body, { key, ctrlKey: true });
  const palette = () => screen.queryByTestId('command-palette-modal');

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('[data-fake]').forEach((el) => el.remove());
  });

  it('leaves the tabs behind an open dialog alone', () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    const a = newTab();
    const b = newTab();
    fireEvent.click(screen.getByTestId('sidebar-new-connection-btn'));
    expect(document.querySelector('[aria-modal="true"]')).not.toBeNull();
    const reached = vi.fn();
    window.addEventListener('keydown', reached);

    // false: the default action (closing the window on Ctrl+W) is prevented
    for (const key of ['w', 'Tab', 's', 'k', 'p', 'f', 'i', 't']) expect(press(key)).toBe(false);

    window.removeEventListener('keydown', reached);
    expect(reached).not.toHaveBeenCalled();
    expect(tabs()).toBe(2);
    expect([hidden(a), hidden(b)]).toEqual([true, false]);
    expect(palette()).toBeNull();
  });

  it('Ctrl+T opens a query tab like the + button', () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    const plus = newTab();
    vi.spyOn(Date, 'now').mockReturnValue(++now);

    expect(press('t')).toBe(false);
    expect(tabs()).toBe(2);
    expect([hidden(plus), hidden(`query-${now}`)]).toEqual([true, false]);
    const title = (id: string) => screen.getByTestId(`tab-item-${id}`).title;
    expect(title(`query-${now}`)).toBe(title(plus));

    // held down
    vi.spyOn(Date, 'now').mockReturnValue(++now);
    fireEvent.keyDown(document.body, { key: 't', ctrlKey: true, repeat: true });
    expect(tabs()).toBe(2);
  });

  describe('with the Thai layout', () => {
    const pressThai = (letter: string) => fireEvent.keyDown(document.body, thaiCtrl(letter));

    it('Ctrl+T, W, K and P work', async () => {
      render(<ThemeProvider><App /></ThemeProvider>);
      newTab();
      vi.spyOn(Date, 'now').mockReturnValue(++now);
      expect(pressThai('t')).toBe(false);
      expect(tabs()).toBe(2);

      // false: the default, closing the window, is prevented
      await act(async () => expect(pressThai('w')).toBe(false));
      expect(tabs()).toBe(1);

      pressThai('k');
      expect(palette()).not.toBeNull();
      pressThai('p');
      expect(palette()).toBeNull();
    });

    it('leaves the tabs behind an open dialog alone', () => {
      render(<ThemeProvider><App /></ThemeProvider>);
      newTab();
      fireEvent.click(screen.getByTestId('sidebar-new-connection-btn'));
      const reached = vi.fn();
      window.addEventListener('keydown', reached);

      for (const letter of ['w', 's', 'k', 'p', 'f', 'i', 't']) expect(pressThai(letter)).toBe(false);

      window.removeEventListener('keydown', reached);
      expect(reached).not.toHaveBeenCalled();
      expect(tabs()).toBe(1);
      expect(palette()).toBeNull();
    });
  });

  it('goes by the letter, not the position: Ctrl+Z on AZERTY sits on the W key and closes no tab', async () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    newTab();
    await act(async () => void fireEvent.keyDown(document.body, { key: 'z', code: 'KeyW', keyCode: 90, ctrlKey: true }));
    expect(tabs()).toBe(1);
  });

  it('ignores a dialog inside a hidden tab', () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    newTab();
    document.body.insertAdjacentHTML('beforeend', '<div data-fake inert><div role="dialog" aria-modal="true"></div></div>');

    press('k');
    expect(palette()).not.toBeNull();
  });

  it('still closes the command palette with the shortcut that opened it', () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    press('k');
    expect(palette()).not.toBeNull();
    press('k');
    expect(palette()).toBeNull();
  });
});
