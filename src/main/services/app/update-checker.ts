import type { UpdateCheckResult } from '../../../shared/types/electron';

const API_URL = 'https://api.github.com/repos/Sirichai-D/unwalldb/releases/latest';
const RELEASES_URL = 'https://github.com/Sirichai-D/unwalldb/releases/';
const TIMEOUT_MS = 5000;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** major.minor.patch with an optional "v"; null for a pre-release or anything else */
function parseVersion(version: unknown): number[] | null {
  const match = typeof version === 'string' ? /^v?(\d+)\.(\d+)\.(\d+)(\+.*)?$/.exec(version) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Negative when current is older than latest, 0 when equal or either cannot be read */
export function compareSemver(current: string, latest: string): number {
  const a = parseVersion(current);
  const b = parseVersion(latest);
  if (!a || !b) return 0;
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** The URL as a browser would read it, if it is inside this project's releases; else null */
export function safeReleaseUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    // "..", "%2e%2e" and backslashes are resolved here, before the prefix is compared
    const { href } = new URL(url);
    return href.startsWith(RELEASES_URL) ? href : null;
  } catch {
    return null;
  }
}

export async function checkForUpdates(currentVersion: string, fetcher: Fetcher): Promise<UpdateCheckResult> {
  try {
    const response = await fetcher(API_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `UnwallDB/${currentVersion}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) return { status: 'error', message: 'No published release found.' };
    if (!response.ok) return { status: 'error', message: `GitHub Releases answered ${response.status}.` };

    const release = (await response.json()) as Record<string, unknown>;
    const parsed = parseVersion(release?.tag_name);
    if (!parsed) return { status: 'error', message: 'The latest release has no readable version number.' };

    const latestVersion = parsed.join('.');
    if (compareSemver(currentVersion, latestVersion) >= 0) {
      return { status: 'up-to-date', currentVersion, latestVersion };
    }
    return {
      status: 'update-available',
      currentVersion,
      latestVersion,
      releaseUrl: safeReleaseUrl(release.html_url) ?? `${RELEASES_URL}latest`,
    };
  } catch {
    return { status: 'error', message: 'Could not reach GitHub Releases.' };
  }
}
