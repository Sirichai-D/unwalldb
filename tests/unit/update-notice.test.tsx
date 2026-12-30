/** Update notice: the quiet startup check, the status bar pill and the About dialog's button */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import type { UpdateCheckResult } from '../../src/shared/types/electron';

const URL_020 = 'https://github.com/Sirichai-D/unwalldb/releases/tag/v0.2.0';
const NEWER: UpdateCheckResult = {
  status: 'update-available',
  currentVersion: '0.1.0',
  latestVersion: '0.2.0',
  releaseUrl: URL_020,
};

const answers = (result: UpdateCheckResult) =>
  vi.mocked(window.unwalldbApi.app.checkForUpdates).mockResolvedValue(result);
const start = () =>
  act(async () => {
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>
    );
  });
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const click = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)));
const pill = () => screen.queryByTestId('status-update');

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('Startup check', () => {
  it('runs once, three seconds after start, and opens the release page from the pill', async () => {
    answers(NEWER);
    await start();
    await wait(2999);
    expect(window.unwalldbApi.app.checkForUpdates).not.toHaveBeenCalled();
    await wait(1);
    expect(pill()).toHaveTextContent('Update available: v0.2.0');
    await click('status-update-btn');
    expect(window.unwalldbApi.app.openReleasePage).toHaveBeenCalledWith(URL_020);
    await wait(60_000);
    expect(window.unwalldbApi.app.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it.each<UpdateCheckResult>([
    { status: 'up-to-date', currentVersion: '0.1.0', latestVersion: '0.1.0' },
    { status: 'error', message: 'Could not reach GitHub Releases.' },
  ])('shows nothing when $status', async (result) => {
    answers(result);
    await start();
    await wait(3000);
    expect(pill()).toBeNull();
    expect(screen.queryByText(/Could not reach/)).toBeNull();
  });

  it('stays hidden for a version the user closed', async () => {
    answers(NEWER);
    await start();
    await wait(3000);
    await click('status-update-dismiss-btn');
    expect(pill()).toBeNull();
    expect(localStorage.getItem('unwalldb_skipped_update_version')).toBe('0.2.0');
  });

  it('does not bring back a closed version on the next start', async () => {
    localStorage.setItem('unwalldb_skipped_update_version', '0.2.0');
    answers(NEWER);
    await start();
    await wait(3000);
    expect(pill()).toBeNull();
  });
});

describe('Check for Updates in About', () => {
  const open = async () => {
    await start();
    await click('status-version-btn');
    await click('about-check-update-btn');
  };
  const status = () => screen.getByTestId('about-update-status');

  it('offers the download, even for a version closed in the status bar', async () => {
    localStorage.setItem('unwalldb_skipped_update_version', '0.2.0');
    answers(NEWER);
    await open();
    expect(status()).toHaveTextContent('UnwallDB v0.2.0 is available');
    await click('about-download-btn');
    expect(window.unwalldbApi.app.openReleasePage).toHaveBeenCalledWith(URL_020);
  });

  it('says the app is up to date', async () => {
    await open();
    expect(status()).toHaveTextContent("You're up to date (v0.1.0)");
    expect(screen.queryByTestId('about-download-btn')).toBeNull();
  });

  it('says why it could not check', async () => {
    answers({ status: 'error', message: 'No published release found.' });
    await open();
    expect(status()).toHaveTextContent('No published release found.');
  });
});
