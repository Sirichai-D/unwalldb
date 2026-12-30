// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: ProfileStore never loses saved connections', () => {
  let tempDir: string;
  const file = (name: string) => path.join(tempDir, name);
  const read = (name: string) => fs.readFileSync(file(name), 'utf8');
  const open = () => new ProfileStore({ storageDir: tempDir });
  const profile = (id: string, extra: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
    id,
    name: `Connection ${id}`,
    dialect: 'mysql',
    host: 'localhost',
    ...extra,
  });

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-durability-'));
    await open().saveProfile(profile('a'), 'secret-a');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['profiles.json', '{ NOT VALID JSON'],
    ['profiles.json', '{}'],
    ['profiles.json', ''],
    ['vault.enc', 'MALFORMED VAULT'],
    ['vault.enc', '[]'],
  ])('refuses to save or delete when %s holds %j, leaving the files as they were', async (name, damaged) => {
    fs.writeFileSync(file(name), damaged, 'utf8');
    const before = [read('profiles.json'), read('vault.enc')];
    const store = open();

    await expect(store.saveProfile(profile('b'), 'secret-b')).rejects.toThrow(name);
    await expect(store.deleteProfile('a')).rejects.toThrow(name);
    expect([read('profiles.json'), read('vault.enc')]).toEqual(before);
    expect(store.getLoadError()).toContain(name);
    expect(store.getLoadError()).toContain(`${name}.bak`);
  });

  it('refuses to save when profiles.json cannot be read', async () => {
    fs.rmSync(file('profiles.json'));
    fs.mkdirSync(file('profiles.json'));
    const before = read('vault.enc');
    const store = open();

    await expect(store.saveProfile(profile('b'), 'secret-b')).rejects.toThrow('profiles.json');
    expect(read('vault.enc')).toBe(before);
  });

  it('keeps the previous file as .bak', async () => {
    const before = read('profiles.json');
    await open().saveProfile(profile('b'), 'secret-b');

    expect(read('profiles.json.bak')).toBe(before);
    expect(JSON.parse(read('profiles.json'))).toHaveLength(2);
    expect(fs.existsSync(file('profiles.json.tmp'))).toBe(false);
  });

  // A directory in the temp file's place makes the write fail
  it.each(['profiles.json', 'vault.enc'])('reports a failed write of %s and keeps the old file', async (name) => {
    const store = open();
    const before = read(name);
    fs.mkdirSync(file(`${name}.tmp`));

    await expect(store.saveProfile(profile('b'), 'secret-b')).rejects.toThrow();
    expect(read(name)).toBe(before);
    expect((await store.listProfiles()).map((p) => p.id)).toEqual(['a']);
  });

  it('reports a failed delete and keeps the profile', async () => {
    const store = open();
    fs.mkdirSync(file('profiles.json.tmp'));

    await expect(store.deleteProfile('a')).rejects.toThrow();
    expect((await store.listProfiles()).map((p) => p.id)).toEqual(['a']);
    expect(await store.getPassword('a')).toBe('secret-a');
  });

  it('reports a password it cannot decrypt, keeps its ciphertext, and lets it be re-entered', async () => {
    fs.writeFileSync(file('vault.enc'), JSON.stringify({ a: 'aes-gcm:broken' }), 'utf8');
    const store = open();

    expect(store.getLoadError()).toBeUndefined();
    await expect(store.getPassword('a')).rejects.toThrow("can't be decrypted");
    await store.saveProfile(profile('b'), 'secret-b');
    expect(JSON.parse(read('vault.enc')).a).toBe('aes-gcm:broken');

    await store.saveProfile(profile('a'), 'secret-again');
    expect(await open().getPassword('a')).toBe('secret-again');
  });
});
