// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { checkForUpdates, compareSemver, safeReleaseUrl } from '../../src/main/services/app/update-checker';

const RELEASES = 'https://github.com/Sirichai-D/unwalldb/releases/';
const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('compareSemver', () => {
  it.each([
    ['0.1.0', 'v0.2.0', -1],
    ['0.9.0', '0.10.0', -1],
    ['0.1.0', 'v0.1.0', 0],
    ['0.2.0', 'v0.1.9', 1],
    ['0.1.0', 'v0.2.0-beta.1', 0],
  ])('%s against %s', (current, latest, sign) => {
    expect(Math.sign(compareSemver(current, latest))).toBe(sign);
  });
});

describe('safeReleaseUrl', () => {
  it('keeps a page of this project', () => {
    expect(safeReleaseUrl(`${RELEASES}tag/v0.2.0`)).toBe(`${RELEASES}tag/v0.2.0`);
  });

  it.each([
    'javascript:alert(1)',
    'file:///C:/Windows/System32/calc.exe',
    'http://github.com/Sirichai-D/unwalldb/releases/latest',
    'https://github.com.example.com/Sirichai-D/unwalldb/releases/latest',
    `${RELEASES}../../../other/repo`,
    `${RELEASES}%2e%2e/%2e%2e/%2e%2e/other/repo`,
    `${RELEASES}..\\..\\..\\other\\repo`,
    'not a url',
    undefined,
  ])('refuses %s', (url) => {
    expect(safeReleaseUrl(url)).toBeNull();
  });
});

describe('checkForUpdates', () => {
  it('reports a newer release, sending only the version', async () => {
    const fetcher = answer({ tag_name: 'v0.2.0', html_url: `${RELEASES}tag/v0.2.0` });
    expect(await checkForUpdates('0.1.0', fetcher)).toEqual({
      status: 'update-available',
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      releaseUrl: `${RELEASES}tag/v0.2.0`,
    });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/Sirichai-D/unwalldb/releases/latest');
    expect(init.headers).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'UnwallDB/0.1.0' });
    expect(init.body).toBeUndefined();
  });

  it('is up to date on the same version', async () => {
    expect(await checkForUpdates('0.1.0', answer({ tag_name: 'v0.1.0' }))).toMatchObject({ status: 'up-to-date' });
  });

  it('replaces a foreign page with the official one', async () => {
    const result = await checkForUpdates('0.1.0', answer({ tag_name: 'v0.2.0', html_url: 'https://evil.example/x' }));
    expect(result).toMatchObject({ releaseUrl: `${RELEASES}latest` });
  });

  it.each([
    [404, 'No published release found.'],
    [403, 'GitHub Releases answered 403.'],
    [429, 'GitHub Releases answered 429.'],
  ])('turns HTTP %i into a message', async (status, message) => {
    expect(await checkForUpdates('0.1.0', answer({}, status))).toEqual({ status: 'error', message });
  });

  it.each([{}, { tag_name: 'nightly' }, null])('refuses a release without a version: %j', async (body) => {
    expect(await checkForUpdates('0.1.0', answer(body))).toMatchObject({ status: 'error' });
  });

  it.each([
    ['a network failure', async () => Promise.reject(new TypeError('fetch failed'))],
    ['a reply that is not JSON', async () => new Response('<html>')],
  ])('does not throw on %s', async (_name, fetcher) => {
    expect(await checkForUpdates('0.1.0', fetcher)).toEqual({
      status: 'error',
      message: 'Could not reach GitHub Releases.',
    });
  });
});
