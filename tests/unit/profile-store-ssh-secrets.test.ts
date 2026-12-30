// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import type { ConnectionProfile, SSHConfig } from '../../src/shared/types/connection';

const SECRETS = ['pw-PLAINTEXT', 'phrase-PLAINTEXT', 'key-PLAINTEXT'];

describe('Unit: ProfileStore SSH secrets', () => {
  let tempDir: string;
  const file = (name: string) => path.join(tempDir, name);
  const open = () => new ProfileStore({ storageDir: tempDir });
  const onDisk = () =>
    fs.readdirSync(tempDir).map((name) => fs.readFileSync(file(name), 'utf8')).join('\n');

  const ssh = (extra: Partial<SSHConfig> = {}): SSHConfig => ({
    enabled: true,
    host: 'bastion',
    port: 22,
    user: 'deploy',
    authType: 'password',
    password: 'pw-PLAINTEXT',
    passphrase: 'phrase-PLAINTEXT',
    privateKey: 'key-PLAINTEXT',
    ...extra,
  });
  const blank = () => ssh({ password: '', passphrase: undefined, privateKey: undefined });
  const profile = (extra: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
    id: 'a',
    name: 'Through SSH',
    dialect: 'mysql',
    host: 'db',
    ssh: ssh(),
    ...extra,
  });
  const secretsOf = (p?: ConnectionProfile) => [p?.ssh?.password, p?.ssh?.passphrase, p?.ssh?.privateKey];
  const none = [undefined, undefined, undefined];

  /** profiles.json as the previous version wrote it */
  const writeLegacy = (...profiles: ConnectionProfile[]) =>
    fs.writeFileSync(file('profiles.json'), JSON.stringify(profiles), 'utf8');

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-ssh-secrets-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps SSH secrets encrypted, hidden from listProfiles, and available to the main process', async () => {
    await open().saveProfile(profile());
    await open().saveProfile(profile({ name: 'Renamed' , ssh: blank() }));
    const store = open();

    for (const secret of SECRETS) expect(onDisk()).not.toContain(secret);
    expect(secretsOf((await store.listProfiles())[0])).toEqual(none);
    expect(secretsOf(await store.getProfile('a'))).toEqual(SECRETS);
    expect(secretsOf((await store.listProfiles())[0])).toEqual(none);
  });

  it('does not write them at all when the password is not to be saved', async () => {
    const store = open();
    await store.saveProfile(profile({ savePassword: false }));

    expect(secretsOf(await store.getProfile('a'))).toEqual(SECRETS);
    expect(secretsOf(await open().getProfile('a'))).toEqual(none);
    for (const secret of SECRETS) expect(onDisk()).not.toContain(secret);
  });

  it('takes saved secrets out of the vault when "save password" is switched off', async () => {
    const store = open();
    await store.saveProfile(profile());
    await store.saveProfile(profile({ savePassword: false, ssh: blank() }));

    expect(secretsOf(await store.getProfile('a'))).toEqual(SECRETS);
    expect(secretsOf(await open().getProfile('a'))).toEqual(none);
  });

  it.each([
    ['SSH is removed from the profile', (s: ProfileStore) => s.saveProfile(profile({ ssh: undefined }))],
    ['the profile is deleted', (s: ProfileStore) => s.deleteProfile('a')],
  ])('removes the secrets when %s', async (_case, act) => {
    const store = open();
    await store.saveProfile(profile());
    await act(store);

    expect(Object.keys(JSON.parse(fs.readFileSync(file('vault.enc'), 'utf8')))).toEqual([]);
  });

  it('fills saved secrets into a profile sent back by the form, without replacing typed ones', async () => {
    const store = open();
    await store.saveProfile(profile());
    const filled = store.withSshSecrets(profile({ ssh: ssh({ password: 'typed', passphrase: undefined }) }));

    expect(filled.ssh).toMatchObject({ password: 'typed', passphrase: 'phrase-PLAINTEXT' });
  });

  it('uses old plaintext secrets, and migrate() leaves none of them on disk', async () => {
    writeLegacy(profile(), profile({ id: 'b', name: 'Unsaved', savePassword: false }));
    const store = open();
    expect(secretsOf(await store.getProfile('a'))).toEqual(SECRETS);

    store.migrate();

    for (const secret of SECRETS) expect(onDisk()).not.toContain(secret);
    expect(fs.existsSync(file('profiles.json.bak'))).toBe(true);
    expect(secretsOf(await open().getProfile('a'))).toEqual(SECRETS);
    expect(secretsOf(await store.getProfile('b'))).toEqual(SECRETS);
    expect(secretsOf(await open().getProfile('b'))).toEqual(none);
  });

  it('also migrates them on the first save of any profile', async () => {
    writeLegacy(profile());
    await open().saveProfile({ id: 'c', name: 'Other', dialect: 'sqlite' });

    for (const secret of SECRETS) expect(onDisk()).not.toContain(secret);
    expect(secretsOf(await open().getProfile('a'))).toEqual(SECRETS);
  });

  it('keeps the other profiles secrets when one is deleted before migrating', async () => {
    writeLegacy(profile(), profile({ id: 'b', name: 'Other' }));
    await open().deleteProfile('a');

    for (const secret of SECRETS) expect(onDisk()).not.toContain(secret);
    expect(secretsOf(await open().getProfile('b'))).toEqual(SECRETS);
  });

  it('does not copy plaintext into .bak when every old secret is replaced by the save', async () => {
    writeLegacy(profile());
    await open().saveProfile(profile({ ssh: ssh({ password: 'new-pw', passphrase: 'new-phrase', privateKey: 'new-key' }) }));

    for (const secret of SECRETS) expect(onDisk()).not.toContain(secret);
  });

  it('keeps the old secrets when a save that replaces them fails', async () => {
    writeLegacy(profile());
    fs.mkdirSync(file('profiles.json.tmp'));
    const store = open();

    await expect(store.saveProfile(profile({ ssh: undefined }))).rejects.toThrow();
    expect(secretsOf(await store.getProfile('a'))).toEqual(SECRETS);
  });

  it('keeps the plaintext usable when migrating fails, and reports it', async () => {
    writeLegacy(profile());
    fs.mkdirSync(file('profiles.json.tmp'));
    const store = open();

    expect(() => store.migrate()).toThrow('profiles.json.tmp');
    expect(secretsOf(await store.getProfile('a'))).toEqual(SECRETS);
  });

  it('migrate() writes nothing when there is no plaintext secret', async () => {
    writeLegacy(profile({ ssh: blank() }));
    open().migrate();

    expect(fs.readdirSync(tempDir)).toEqual(['profiles.json']);
  });
});
