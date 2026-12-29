// @vitest-environment node
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileStore } from '../../src/main/services/storage/profile-store';

const fakeElectron = vi.hoisted(() => ({ isPackaged: false, userData: '' }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return fakeElectron.isPackaged;
    },
    getPath: () => fakeElectron.userData,
  },
  safeStorage: { isEncryptionAvailable: () => false },
}));

describe('copying the ~/.craftdb profiles of older versions', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'craftdb-legacy-'));
    fakeElectron.userData = path.join(root, 'userData');
    fs.mkdirSync(path.join(root, '.craftdb'));
    fs.writeFileSync(path.join(root, '.craftdb', 'profiles.json'), '[{"id":"legacy-one","name":"legacy-one"}]');
    // the real home must never be read
    vi.stubEnv('USERPROFILE', root);
    vi.stubEnv('HOME', root);
    vi.stubEnv('VITEST', '');
    vi.stubEnv('NODE_ENV', 'production');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('happens in the installed app', () => {
    fakeElectron.isPackaged = true;
    expect(os.homedir()).toBe(root);
    new ProfileStore();
    expect(fs.readFileSync(path.join(fakeElectron.userData, 'profiles.json'), 'utf-8')).toContain('legacy-one');
  });

  it('does not happen in a run from source', () => {
    fakeElectron.isPackaged = false;
    expect(os.homedir()).toBe(root);
    new ProfileStore();
    // the store may write its own empty list; nothing may come from the old folder
    const file = path.join(fakeElectron.userData, 'profiles.json');
    expect(fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '').not.toContain('legacy-one');
  });
});
