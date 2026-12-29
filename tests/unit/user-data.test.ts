import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUserData } from '../../src/main/user-data';

let base: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'userdata-'));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const fakeApp = (hasSwitch = false, isPackaged = true) => ({
  isPackaged,
  commandLine: { hasSwitch: (name: string) => hasSwitch && name === 'user-data-dir' },
  getPath: () => base,
  setPath: vi.fn(),
});
const run = (hasSwitch = false) => {
  const app = fakeApp(hasSwitch);
  useUserData(app as never);
  return app.setPath;
};
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
  fs.writeFileSync(path.join(base, file), text);
};
const read = (file: string) => fs.readFileSync(path.join(base, file), 'utf8');
const exists = (file: string) => fs.existsSync(path.join(base, file));

function oldFolder() {
  for (const file of ['Local State', 'profiles.json', 'vault.enc', 'Local Storage/leveldb/000003.log', 'logs/LogHistory.txt']) {
    write(`craftdb/${file}`, file);
  }
  write('craftdb/Local Storage/leveldb/LOCK', '');
  write('craftdb/lockfile', '');
  write('craftdb/Cache/data_0', 'cache');
}

it('copies the old data folder and leaves it in place', () => {
  oldFolder();
  expect(run()).toHaveBeenCalledWith('userData', path.join(base, 'unwalldb'));
  for (const file of ['Local State', 'profiles.json', 'vault.enc', 'Local Storage/leveldb/000003.log', 'logs/LogHistory.txt']) {
    expect(read(`unwalldb/${file}`)).toBe(file);
    expect(read(`craftdb/${file}`)).toBe(file);
  }
  for (const file of ['Local Storage/leveldb/LOCK', 'lockfile', 'Cache']) expect(exists(`unwalldb/${file}`)).toBe(false);
});

it('never copies over a folder that is already in use', () => {
  oldFolder();
  write('unwalldb/Local State', 'new key');
  write('unwalldb/profiles.json', 'new profiles');
  run();
  expect(read('unwalldb/profiles.json')).toBe('new profiles');
});

it('redoes a copy that stopped half way', () => {
  oldFolder();
  write('unwalldb/profiles.json', 'half');
  write('unwalldb/Local Storage/leveldb/stale.log', 'stale');
  run();
  expect(read('unwalldb/profiles.json')).toBe('profiles.json');
  expect(exists('unwalldb/Local Storage/leveldb/stale.log')).toBe(false);
});

it('starts empty on a machine that never had the old folder', () => {
  expect(run()).toHaveBeenCalledWith('userData', path.join(base, 'unwalldb'));
  expect(fs.readdirSync(path.join(base, 'unwalldb'))).toEqual([]);
});

it('stays on the old folder when the copy fails', () => {
  oldFolder();
  // a file where a folder has to go
  write('unwalldb', 'in the way');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(run()).toHaveBeenCalledWith('userData', path.join(base, 'craftdb'));
  error.mockRestore();
});

it('gives a run from source its own folder and copies nothing into it', () => {
  oldFolder();
  const app = fakeApp(false, false);
  useUserData(app as never);
  expect(app.setPath).toHaveBeenCalledWith('userData', path.join(base, 'unwalldb-dev'));
  expect(exists('unwalldb-dev')).toBe(false);
  expect(exists('unwalldb')).toBe(false);
});

it('leaves a --user-data-dir switch alone', () => {
  oldFolder();
  expect(run(true)).not.toHaveBeenCalled();
  expect(exists('unwalldb')).toBe(false);
});
