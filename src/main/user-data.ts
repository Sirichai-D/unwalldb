import * as fs from 'node:fs';
import * as path from 'node:path';
import type { App } from 'electron';

/**
 * Sets the data folder. A run from source keeps its own data, apart from the installed app's.
 * A --user-data-dir switch wins.
 */
export function useUserData(app: Pick<App, 'isPackaged' | 'commandLine' | 'getPath' | 'setPath'>): void {
  if (app.commandLine.hasSwitch('user-data-dir')) return;
  const dir = path.join(app.getPath('appData'), app.isPackaged ? 'unwalldb' : 'unwalldb-dev');
  fs.mkdirSync(dir, { recursive: true });
  app.setPath('userData', dir);
}
