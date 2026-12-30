// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: ProfileStore "save password" switched off', () => {
  let tempDir: string;
  const open = (fallbackKey?: Buffer) => new ProfileStore({ storageDir: tempDir, fallbackKey });
  const keys = (name: string) => Object.keys(JSON.parse(fs.readFileSync(path.join(tempDir, name), 'utf8')));
  const profile = (extra: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
    id: 'a',
    name: 'A',
    dialect: 'mysql',
    host: 'db',
    ...extra,
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-save-password-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['left blank', ''],
    ['not sent', undefined],
    ['typed again', 'secret'],
  ])('removes the password from vault.enc and its .bak when it is %s', async (_case, password) => {
    const store = open();
    await store.saveProfile(profile(), 'secret');
    await store.saveProfile(profile({ savePassword: false }), password);

    expect(keys('vault.enc')).toEqual([]);
    expect(keys('vault.enc.bak')).toEqual([]);
    expect(await store.getPassword('a')).toBe('secret');
    expect(await open().getPassword('a')).toBeUndefined();
  });

  it('saves the password held in memory when switched back on', async () => {
    const store = open();
    await store.saveProfile(profile({ savePassword: false }), 'secret');
    await store.saveProfile(profile({ savePassword: true }), '');

    expect(await open().getPassword('a')).toBe('secret');
  });

  it('removes a password that can no longer be decrypted', async () => {
    await open().saveProfile(profile(), 'secret');
    const store = open(crypto.randomBytes(32));
    await store.saveProfile(profile({ savePassword: false }), '');

    expect(keys('vault.enc')).toEqual([]);
    expect(keys('vault.enc.bak')).toEqual([]);
  });

  it('leaves no copy of a deleted profile secret in .bak', async () => {
    const store = open();
    await store.saveProfile(profile(), 'secret');
    await store.deleteProfile('a');

    expect(keys('vault.enc.bak')).toEqual([]);
  });
});
