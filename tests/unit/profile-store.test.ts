// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: ProfileStore Encryption & Storage', () => {
  let tempDir: string;
  let store: ProfileStore;

  beforeEach(() => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-unit-store-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
    store = new ProfileStore({ storageDir: tempDir });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('saves and lists profiles across multiple dialects', async () => {
    const p1: ConnectionProfile = {
      id: 'prof-my',
      name: 'MySQL Prod',
      dialect: 'mysql',
      host: '10.0.0.1',
      port: 3306,
      environment: 'prod',
    };
    const p2: ConnectionProfile = {
      id: 'prof-pg',
      name: 'PG Dev',
      dialect: 'postgres',
      host: 'localhost',
      port: 5432,
      environment: 'dev',
    };

    await store.saveProfile(p1);
    await store.saveProfile(p2);

    const list = await store.listProfiles();
    expect(list.length).toBe(2);

    const retrievedP1 = await store.getProfile('prof-my');
    expect(retrievedP1?.name).toBe('MySQL Prod');
    expect(retrievedP1?.dialect).toBe('mysql');
  });

  it('deletes profile from store and vault', async () => {
    const profile: ConnectionProfile = {
      id: 'to-delete',
      name: 'Temp DB',
      dialect: 'sqlite',
      filePath: ':memory:',
    };

    await store.saveProfile(profile, 'temppass');
    let list = await store.listProfiles();
    expect(list.some((p) => p.id === 'to-delete')).toBe(true);

    await store.deleteProfile('to-delete');
    list = await store.listProfiles();
    expect(list.some((p) => p.id === 'to-delete')).toBe(false);

    const pass = await store.getPassword('to-delete');
    expect(pass).toBeUndefined();
  });

  it('never stores raw plaintext password in profile object or profiles.json', async () => {
    const profile: ConnectionProfile = {
      id: 'secure-prof',
      name: 'Secure DB',
      dialect: 'mysql',
      host: '127.0.0.1',
    };

    await store.saveProfile(profile, 'PlaintextShouldNotBeHere');

    // Profile returned does not have password property
    const loaded = await store.getProfile('secure-prof');
    expect((loaded as any).password).toBeUndefined();

    // Raw profiles.json does not contain plaintext password
    const rawJson = fs.readFileSync(path.join(tempDir, 'profiles.json'), 'utf8');
    expect(rawJson).not.toContain('PlaintextShouldNotBeHere');
  });

  it('encrypts and decrypts Thai Unicode and special character passwords with byte fidelity', async () => {
    const thaiPassword = 'รหัสผ่าน_unwalldb_ทดสอบ#555!@$';
    const profile: ConnectionProfile = {
      id: 'thai-prof',
      name: 'Thai Connection',
      dialect: 'postgres',
      host: 'localhost',
      savePassword: true,
    };

    await store.saveProfile(profile, thaiPassword);

    const decrypted = await store.getPassword('thai-prof');
    expect(decrypted).toBe(thaiPassword);
    expect(decrypted).toContain('รหัสผ่าน');

    // Special meta-characters test
    const trickyPassword = 'p"a\'s$s\\w/o`r{d}:1;--';
    await store.saveProfile({ ...profile, id: 'tricky-prof', name: 'Tricky Connection' }, trickyPassword);
    const decryptedTricky = await store.getPassword('tricky-prof');
    expect(decryptedTricky).toBe(trickyPassword);
  });

  it('handles in-memory password mode when savePassword is false', async () => {
    const inMemProfile: ConnectionProfile = {
      id: 'in-mem-prof',
      name: 'Transient Password Profile',
      dialect: 'mysql',
      host: '127.0.0.1',
      savePassword: false,
    };

    await store.saveProfile(inMemProfile, 'SessionOnlyPassword123');

    // Password is available in memory
    const pass = await store.getPassword('in-mem-prof');
    expect(pass).toBe('SessionOnlyPassword123');

    // Password is NOT written to vault.enc on disk
    const vaultRaw = fs.existsSync(path.join(tempDir, 'vault.enc'))
      ? fs.readFileSync(path.join(tempDir, 'vault.enc'), 'utf8')
      : '{}';
    expect(vaultRaw).not.toContain('in-mem-prof');

    // Clearing transient passwords drops it
    store.clearTransientPasswords();
    const passAfterClear = await store.getPassword('in-mem-prof');
    expect(passAfterClear).toBeUndefined();
  });

  it('rejects duplicate connection names even across different database types', async () => {
    await store.saveProfile({
      id: 'dup-mysql',
      name: 'Shared Server Name',
      dialect: 'mysql',
      host: '127.0.0.1',
    });

    await expect(
      store.saveProfile({
        id: 'dup-pg',
        name: 'shared server name',
        dialect: 'postgres',
        host: '127.0.0.1',
      })
    ).rejects.toThrow(/already exists/i);
  });
});
