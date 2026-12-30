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
it('keeps the installed app\'s data in its own folder', () => {
  expect(run()).toHaveBeenCalledWith('userData', path.join(base, 'unwalldb'));
});

it('gives a run from source a folder of its own', () => {
  const app = fakeApp(false, false);
  useUserData(app as never);
  expect(app.setPath).toHaveBeenCalledWith('userData', path.join(base, 'unwalldb-dev'));
});

it('leaves a --user-data-dir switch alone', () => {
  expect(run(true)).not.toHaveBeenCalled();
});
