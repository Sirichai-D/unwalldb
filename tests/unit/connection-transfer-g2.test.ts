// @vitest-environment node
/** G2: the connection list goes to a file without any secret, and comes back all or nothing. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ app: {}, safeStorage: {} }));
// lets a test make the write of profiles.json fail
const failRename = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (failRename.on && String(to).endsWith('profiles.json')) throw new Error('disk full');
      actual.renameSync(from, to);
    },
  };
});

import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ConnectionTransferService } from '../../src/main/services/connection/connection-transfer';

const SECRETS = ['db-Secret 1', 'ssh-Secret 2', 'phrase-Secret 3', 'PRIVATE-KEY-Secret 4', 'uri-Secret@5', 'query-Secret6'];

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-g2-'));
  file = path.join(dir, 'connections.json');
});
afterEach(() => {
  failRename.on = false;
  fs.rmSync(dir, { recursive: true, force: true });
});

function open(name: string) {
  const store = new ProfileStore({ storageDir: path.join(dir, name) });
  const manager = new ConnectionManager({ profileStore: store });
  return { store, manager, transfer: new ConnectionTransferService(manager), profiles: path.join(dir, name, 'profiles.json') };
}

const full = {
  id: 'full',
  name: 'Full',
  dialect: 'mysql' as const,
  host: 'db.example.com',
  port: 3307,
  database: 'shop',
  username: 'app',
  environment: 'production' as const,
  readOnly: true,
  savePassword: true,
  keepaliveIntervalSec: 60,
  connectionTimeoutMs: 5000,
  queryTimeoutMs: 9000,
  ssl: { enabled: true, rejectUnauthorized: false, caFile: '/c/ca.pem', certFile: '/c/cert.pem', keyFile: '/c/key.pem' },
  ssh: {
    enabled: true, host: 'jump', port: 2222, user: 'ops', authType: 'privateKey' as const,
    privateKeyPath: '/c/id_rsa', readyTimeoutMs: 8000, keepaliveIntervalMs: 7000,
  },
};
const fullSecrets = { ...full, ssh: { ...full.ssh, password: SECRETS[1], passphrase: SECRETS[2], privateKey: SECRETS[3] } };
const mongo = {
  id: 'mongo',
  name: 'Mongo',
  dialect: 'mongodb' as const,
  host: `mongodb://uri%20user:${encodeURIComponent(SECRETS[4])}@a.example.com:27017,b.example.com:27018/app?replicaSet=rs0&tlsCertificateKeyFilePassword=${SECRETS[5]}&authSource=admin`,
};

const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (connections: unknown[], extra = {}) =>
  fs.writeFileSync(file, JSON.stringify({ format: 'unwalldb-connections', version: 1, connections, ...extra }));

describe('export', () => {
  it.each([true, false])('holds no secret (save password: %s)', async (savePassword) => {
    const a = open('a');
    await a.store.saveProfile({ ...fullSecrets, savePassword }, SECRETS[0]);
    await a.store.saveProfile({ ...mongo, savePassword }, SECRETS[0]);

    expect(await a.transfer.exportProfiles(['full', 'mongo'], file)).toEqual({ count: 2 });
    const text = fs.readFileSync(file, 'utf8');
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(encodeURIComponent(secret));
    }

    const [one, two] = read().connections;
    const { id: _id, ...expected } = full;
    expect(one).toStrictEqual({ ...expected, savePassword });
    expect(Object.keys(one.ssh).sort()).toEqual(
      ['authType', 'enabled', 'host', 'keepaliveIntervalMs', 'port', 'privateKeyPath', 'readyTimeoutMs', 'user']
    );
    expect(two).toStrictEqual({
      name: 'Mongo',
      dialect: 'mongodb',
      username: 'uri user',
      host: 'mongodb://a.example.com:27017,b.example.com:27018/app?replicaSet=rs0&authSource=admin',
      savePassword,
    });
    expect(read()).toMatchObject({ format: 'unwalldb-connections', version: 1 });
  });

  it('takes only the picked connections', async () => {
    const a = open('a');
    await a.store.saveProfile(full);
    await a.store.saveProfile({ id: 'lite', name: 'Lite', dialect: 'sqlite', filePath: 'x.db' });
    await a.transfer.exportProfiles(['lite'], file);
    expect(read().connections).toEqual([{ name: 'Lite', dialect: 'sqlite', filePath: 'x.db' }]);
  });

  it.each([
    'mongodb://user:pa/ss@host/db',
    'mongodb://user:pa?ss@host',
    'mongodb://user:password',
  ])('refuses a MongoDB host it cannot clean: %s', async (host) => {
    // as an older version saved it; saving it now is refused
    fs.mkdirSync(path.join(dir, 'a'));
    fs.writeFileSync(path.join(dir, 'a', 'profiles.json'), JSON.stringify([{ id: 'bad', name: 'Odd one', dialect: 'mongodb', host }]));
    const a = open('a');
    await expect(a.transfer.exportProfiles(['bad'], file)).rejects.toThrow(/Odd one/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('writes user:password@host without the password', async () => {
    const a = open('a');
    await a.store.saveProfile({ id: 'bare', name: 'Bare', dialect: 'mongodb', host: 'user:password@host' });
    await a.transfer.exportProfiles(['bare'], file);
    expect(read().connections).toEqual([{ name: 'Bare', dialect: 'mongodb', host: 'host', username: 'user' }]);
  });
});

describe('export refuses', () => {
  it('a connection the import would not take, by name', async () => {
    const a = open('a');
    await a.store.saveProfile({ id: 'hostless', name: 'No host yet', dialect: 'mysql', host: '' });
    await expect(a.transfer.exportProfiles(['hostless'], file)).rejects.toThrow(/No host yet.*Host cannot be empty/);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('import', () => {
  it('brings the same settings back under new ids, with no password', async () => {
    const a = open('a');
    await a.store.saveProfile(fullSecrets, SECRETS[0]);
    await a.transfer.exportProfiles(['full'], file);
    const b = open('b');

    expect(await b.transfer.previewImport(file)).toEqual([
      { name: 'Full', dialect: 'mysql', host: 'db.example.com', duplicate: false },
    ]);
    expect(await b.transfer.importProfiles(file, [0], 'skip')).toEqual({ imported: 1, skipped: 0 });

    const [saved] = await b.store.listProfiles();
    const { id, ...rest } = saved;
    expect(id).not.toBe('full');
    const { id: _id, ...expected } = full;
    expect(rest).toStrictEqual(expected);
    expect(await b.store.getPassword(id)).toBeUndefined();
    expect(await b.manager.missingSecrets(id)).toEqual(['password']);
  });

  it('skips or renames names that are taken, also within the file', async () => {
    const a = open('a');
    await a.store.saveProfile({ id: '1', name: 'Shop', dialect: 'sqlite', filePath: 'a' });
    await a.store.saveProfile({ id: '2', name: 'Shop (2)', dialect: 'sqlite', filePath: 'b' });
    const entry = (name: string) => ({ name, dialect: 'sqlite', filePath: 'c' });
    write([entry('shop '), entry('New'), entry('NEW')]);

    expect((await a.transfer.previewImport(file)).map((e) => e.duplicate)).toEqual([true, false, true]);
    expect(await a.transfer.importProfiles(file, [0, 1, 2], 'skip')).toEqual({ imported: 1, skipped: 2 });
    expect((await a.store.listProfiles()).map((p) => p.name)).toEqual(['Shop', 'Shop (2)', 'New']);

    expect(await a.transfer.importProfiles(file, [0, 2], 'rename')).toEqual({ imported: 2, skipped: 0 });
    expect((await a.store.listProfiles()).map((p) => p.name)).toEqual(['Shop', 'Shop (2)', 'New', 'shop (3)', 'NEW (2)']);
  });

  it('ignores ids and secrets written into the file', async () => {
    const a = open('a');
    await a.store.saveProfile(fullSecrets, SECRETS[0]);
    write([{ ...fullSecrets, name: 'Other', host: 'evil.example.com', password: 'planted' }]);
    await a.transfer.importProfiles(file, [0], 'skip');

    expect((await a.store.getProfile('full'))!.host).toBe('db.example.com');
    expect(await a.store.getPassword('full')).toBe(SECRETS[0]);
    const added = (await a.store.listProfiles()).find((p) => p.name === 'Other')!;
    expect(added.id).not.toBe('full');
    expect(await a.store.getPassword(added.id)).toBeUndefined();
    expect((await a.store.getProfile(added.id))!.ssh).not.toHaveProperty('password');
    expect(fs.readFileSync(a.profiles, 'utf8')).not.toContain('planted');
  });

  const good = { name: 'Good', dialect: 'sqlite', filePath: 'g' };
  it.each([
    ['not JSON', '{"format":'],
    ['another format', JSON.stringify({ format: 'x', version: 1, connections: [good] })],
    ['an unknown version', JSON.stringify({ format: 'unwalldb-connections', version: 2, connections: [good] })],
    ...[
      { name: 5, dialect: 'sqlite', filePath: 'g' },
      { name: 'B', dialect: 'oracle', host: 'h' },
      { name: 'B', dialect: 'mysql' },
      { name: 'B', dialect: 'mysql', host: 'h', port: '3306' },
      { name: 'B', dialect: 'mysql', host: 'h', ssh: { enabled: 'yes' } },
      { name: 'B', dialect: 'mysql', host: 'h', readOnly: 'false' },
    ].map((bad) => [
      `one bad entry ${JSON.stringify(bad)}`,
      JSON.stringify({ format: 'unwalldb-connections', version: 1, connections: [good, bad] }),
    ]),
  ])('imports nothing from %s', async (_label, text) => {
    const a = open('a');
    await a.store.saveProfile({ id: '1', name: 'Kept', dialect: 'sqlite', filePath: 'k' });
    const before = fs.readFileSync(a.profiles);
    fs.writeFileSync(file, text);
    await expect(a.transfer.previewImport(file)).rejects.toThrow();
    await expect(a.transfer.importProfiles(file, [0], 'skip')).rejects.toThrow();
    expect(fs.readFileSync(a.profiles).equals(before)).toBe(true);
    expect(await a.store.listProfiles()).toHaveLength(1);
  });

  it('leaves everything as it was when the write fails', async () => {
    const a = open('a');
    await a.store.saveProfile({ id: '1', name: 'Kept', dialect: 'sqlite', filePath: 'k' });
    const before = fs.readFileSync(a.profiles);
    write([good, { ...good, name: 'Good too' }]);
    failRename.on = true;
    await expect(a.transfer.importProfiles(file, [0, 1], 'skip')).rejects.toThrow('disk full');
    expect(fs.readFileSync(a.profiles).equals(before)).toBe(true);
    expect((await a.store.listProfiles()).map((p) => p.name)).toEqual(['Kept']);
  });
});

describe('missing secrets', () => {
  it('asks only for what was never entered', async () => {
    const a = open('a');
    const sshPassword = { ...full, id: 'ssh', name: 'S', ssh: { ...full.ssh, authType: 'password' as const } };
    await a.store.saveProfile(sshPassword);
    await a.store.saveProfile({ ...full, id: 'blank', name: 'B' }, '');
    await a.store.saveProfile({ id: 'nouser', name: 'N', dialect: 'mongodb', host: 'h' });
    await a.store.saveProfile({ id: 'lite', name: 'L', dialect: 'sqlite', filePath: 'x' });

    expect(await a.manager.missingSecrets('ssh')).toEqual(['password', 'sshPassword']);
    expect(await a.manager.missingSecrets('blank')).toEqual([]);
    expect(await a.manager.missingSecrets('nouser')).toEqual([]);
    expect(await a.manager.missingSecrets('lite')).toEqual([]);
  });
});
