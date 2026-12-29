import * as fs from 'node:fs';
import * as path from 'node:path';
import type { App } from 'electron';

// holds the key safeStorage encrypts with, so it is copied last and marks a finished copy
const STATE = 'Local State';

/** Copies what the app saved under its first name; the old folder is only read */
export function copyOldUserData(from: string, to: string): void {
  if (fs.existsSync(path.join(to, STATE)) || !fs.existsSync(path.join(from, STATE))) return;
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.isFile() && entry.name !== STATE && entry.name !== 'lockfile') {
      fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
    }
  }
  for (const dir of ['Local Storage', 'logs']) {
    if (!fs.existsSync(path.join(from, dir))) continue;
    // left over from a copy that stopped half way
    fs.rmSync(path.join(to, dir), { recursive: true, force: true });
    fs.cpSync(path.join(from, dir), path.join(to, dir), {
      recursive: true,
      filter: (source) => path.basename(source) !== 'LOCK',
    });
  }
  const partial = path.join(to, `${STATE}.copying`);
  fs.copyFileSync(path.join(from, STATE), partial);
  fs.renameSync(partial, path.join(to, STATE));
}

/**
 * Sets the data folder. The installed app brings the old one over on first use; a run from source keeps
 * its own data, apart from the installed app's. A --user-data-dir switch wins.
 */
export function useUserData(app: Pick<App, 'isPackaged' | 'commandLine' | 'getPath' | 'setPath'>): void {
  if (app.commandLine.hasSwitch('user-data-dir')) return;
  if (!app.isPackaged) {
    app.setPath('userData', path.join(app.getPath('appData'), 'unwalldb-dev'));
    return;
  }
  const old = path.join(app.getPath('appData'), 'craftdb');
  let dir = path.join(app.getPath('appData'), 'unwalldb');
  try {
    fs.mkdirSync(dir, { recursive: true });
    copyOldUserData(old, dir);
  } catch (err) {
    // keep showing the saved connections; the copy is tried again next start
    console.error('Could not copy the old data folder:', err);
    dir = old;
  }
  app.setPath('userData', dir);
}
