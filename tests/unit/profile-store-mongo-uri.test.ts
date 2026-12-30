// @vitest-environment node
/** A password inside a MongoDB host goes to the vault, never to profiles.json. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ConnectionProfile } from '../../src/shared/types/connection';

const PASSWORD = 'p@ss:/%Secret';
const RAW = encodeURIComponent(PASSWORD);
const URI = `mongodb://app%20user:${RAW}@a:27017,b:27018/shop?replicaSet=rs0&authSource=admin`;
const CLEAN = 'mongodb://a:27017,b:27018/shop?replicaSet=rs0&authSource=admin';

describe('ProfileStore: password in a MongoDB URI', () => {
  let dir: string;
  let warn: ReturnType<typeof vi.spyOn>;
  const file = (name: string) => path.join(dir, name);
  const open = () => new ProfileStore({ storageDir: dir });
  const onDisk = () => fs.readdirSync(dir).map((name) => fs.readFileSync(file(name), 'utf8')).join('\n');
  const expectNothingReadable = () => {
    expect(onDisk()).not.toContain(PASSWORD);
    expect(onDisk()).not.toContain(RAW);
  };
  const profile = (extra: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
    id: 'm', name: 'Mongo', dialect: 'mongodb', host: URI, ...extra,
  });
  /** What an older version left: the profile as it was typed, and maybe a vault entry */
  const legacy = async (extra: Partial<ConnectionProfile> = {}, stored?: string) => {
    if (stored !== undefined) await open().saveProfile(profile({ host: 'x' }), stored);
    fs.rmSync(file('profiles.json.bak'), { force: true });
    fs.writeFileSync(file('profiles.json'), JSON.stringify([profile(extra)]), 'utf8');
    const store = open();
    store.migrate();
    return store;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-mongo-uri-'));
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('save moves username and password out of the URI, and both survive a restart', async () => {
    await open().saveProfile(profile(), '');
    const store = open();

    expectNothingReadable();
    expect(await store.listProfiles()).toEqual([profile({ host: CLEAN, username: 'app user' })]);
    expect(await store.getPassword('m')).toBe(PASSWORD);
  });

  it('save handles user:password@host without a scheme', async () => {
    await open().saveProfile(profile({ host: `app:${RAW}@db.example.com` }));
    const store = open();

    expectNothingReadable();
    expect(await store.getProfile('m')).toMatchObject({ host: 'db.example.com', username: 'app' });
    expect(await store.getPassword('m')).toBe(PASSWORD);
  });

  it('migration moves it too, .bak included', async () => {
    const store = await legacy();

    expect(await store.listProfiles()).toEqual([profile({ host: CLEAN, username: 'app user' })]);
    expect(fs.existsSync(file('profiles.json.bak'))).toBe(true);
    expectNothingReadable();
    expect(await open().getPassword('m')).toBe(PASSWORD);
  });

  describe('which password wins', () => {
    it.each<[string, string | undefined, string | undefined, string]>([
      ['username blank: the URI', undefined, 'typed', PASSWORD],
      ['same username, one typed: the typed one', 'app user', 'typed', 'typed'],
      ['same username, none typed: the URI', 'app user', '', PASSWORD],
    ])('save, %s', async (_case, username, typed, expected) => {
      await open().saveProfile(profile({ host: 'x' }), 'stored');
      await open().saveProfile(profile({ username }), typed);
      expect(await open().getPassword('m')).toBe(expected);
    });

    it.each<[string, string | undefined, string | undefined, string]>([
      ['username blank: the URI', undefined, 'stored', PASSWORD],
      ['same username, one stored: the stored one', 'app user', 'stored', 'stored'],
      ['same username, a blank one stored: the URI', 'app user', '', PASSWORD],
      ['same username, none stored: the URI', 'app user', undefined, PASSWORD],
    ])('migration, %s', async (_case, username, stored, expected) => {
      await legacy({ username }, stored);
      expect(await open().getPassword('m')).toBe(expected);
      expectNothingReadable();
    });

    it('migration, same username, the stored one cannot be decrypted: the URI', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      fs.writeFileSync(file('vault.enc'), JSON.stringify({ m: 'aes-gcm:AAAA' }), 'utf8');
      await legacy({ username: 'app user' });
      expect(await open().getPassword('m')).toBe(PASSWORD);
    });
  });

  it.each([
    ['save', async () => {
      const store = open();
      await store.saveProfile(profile({ savePassword: false }));
      return store;
    }],
    ['migration', () => legacy({ savePassword: false }, 'stored')],
  ])('with "save password" off, %s keeps it in memory only', async (_case, act) => {
    const store = await act();
    expect(await store.getPassword('m')).toBe(PASSWORD);
    expect(await open().getPassword('m')).toBeUndefined();
    expect((await open().getProfile('m'))?.host).toBe(CLEAN);
    expectNothingReadable();
  });

  it('another username: save refuses and writes nothing', async () => {
    await expect(open().saveProfile(profile({ username: 'root' }))).rejects.toThrow(/Username.*root.*app user/);
    expect(fs.existsSync(file('profiles.json'))).toBe(false);
  });

  it('another username: migration keeps the profile and warns without the password; fixing it cleans the .bak', async () => {
    const store = await legacy({ username: 'root' });
    expect(await store.getProfile('m')).toEqual(profile({ username: 'root' }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(' ')).toContain('Mongo');
    expect(warn.mock.calls.flat().join(' ')).not.toContain(RAW);

    await store.saveProfile(profile({ username: '' }));
    expectNothingReadable();
  });

  it('deleting a profile that kept its password leaves none in the .bak', async () => {
    const store = await legacy({ username: 'root' });
    await store.deleteProfile('m');
    expectNothingReadable();
  });

  it.each(['mongodb://user:pa/Secret@host/db', 'mongodb://alice:1234/Secret@localhost:27017/db', 'mongodb://alice:12@34/Secret@localhost/db', 'mongodb://user:pa?Secret@host', 'mongodb://user:%zzSecret@host', 'mongodb://:Secret@host'])(
    'credentials that cannot be read: save says so, migration keeps them (%s)',
    async (host) => {
      const error = await open().saveProfile(profile({ host })).catch((e) => e);
      expect(error.message).toMatch(/percent-encode/i);
      expect(error.message).not.toContain('Secret');

      expect((await (await legacy({ host })).getProfile('m'))?.host).toBe(host);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  );

  it.each([URI, `app:${RAW}@db.example.com`, 'mongodb://alice:1234/Secret@localhost:27017/db'])(
    'import refuses a host that still holds a password, and writes nothing: %s',
    async (host) => {
      const { id: _id, ...bad } = profile({ name: 'Bad', host });
      const error = await open().importProfiles([{ name: 'Good', dialect: 'mongodb', host: 'a' }, bad], 'skip').catch((e) => e);
      expect(error.message).toMatch(/"Bad".*MongoDB host/);
      expect(error.message).not.toMatch(/Secret/);
      expect(fs.readdirSync(dir)).toEqual([]);
    }
  );

  it.each(['mongodb://a:27017/db', 'mongodb://a:27017/db?appName=@acct@', 'mongodb://only@a/db', 'mongodb://a:10255/?appName=@acct@', 'db.example.com', '[::1]'])(
    'leaves a host without a password alone: %s',
    async (host) => {
      await open().saveProfile(profile({ host }));
      expect((await open().getProfile('m'))?.host).toBe(host);
      expect((await open().getProfile('m'))?.username).toBeUndefined();
    }
  );

  it.each([
    URI,
    `mongodb://app:${RAW}@a/db`,
    `mongodb://app:${RAW}@a/?authMechanism=SCRAM-SHA-1&authSource=x`,
    'mongodb://acct:key==@acct.example.com:10255/?ssl=true&appName=@acct@', // Azure Cosmos DB
  ])('the driver reads the same from what is stored: %s', async (host) => {
    await open().saveProfile(profile({ host }));
    const store = open();
    const saved = (await store.getProfile('m'))!;
    expect(saved.host).not.toBe(host);
    const read = (uri: string, options = {}) => {
      const { credentials, hosts, dbName, tls, appName, replicaSet } = new MongoClient(uri, options).options;
      const { username, password, source, mechanism } = credentials!;
      return { username, password, source, mechanism, hosts: hosts.map(String), dbName, tls, appName, replicaSet };
    };
    expect(read(saved.host!, { auth: { username: saved.username, password: await store.getPassword('m') } })).toEqual(read(host));
  });
});
