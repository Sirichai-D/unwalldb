import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Dialog, Session } from 'electron';

/** The folder the user last picked a file in, kept between runs */
export function createFolderMemory(storeFile: string) {
  const read = (): string | undefined => {
    try {
      const folder = JSON.parse(fs.readFileSync(storeFile, 'utf8'))?.folder;
      return typeof folder === 'string' && fs.existsSync(folder) ? folder : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    /** Where a dialog should open: a full path the caller gave wins, a file name goes into the last folder */
    startAt(defaultPath?: string): string | undefined {
      if (defaultPath && path.isAbsolute(defaultPath)) return defaultPath;
      const folder = read();
      if (!folder) return defaultPath;
      return defaultPath ? path.join(folder, defaultPath) : folder;
    },
    remember(folder: string): void {
      try {
        fs.writeFileSync(storeFile, JSON.stringify({ folder }), 'utf8');
      } catch {
        // the next dialog only starts somewhere else
      }
    },
  };
}

export type FolderMemory = ReturnType<typeof createFolderMemory>;

/** Makes every open and save dialog of the app start in the last used folder */
export function rememberDialogFolder(dialog: Dialog, memory: FolderMemory): void {
  const wrap = (name: 'showOpenDialog' | 'showSaveDialog') => {
    const original = (dialog[name] as (...args: any[]) => Promise<any>).bind(dialog);
    (dialog as any)[name] = async (...args: any[]) => {
      // (options), (window, options), or a window alone
      const last = args[args.length - 1];
      const given = last && typeof last.isDestroyed !== 'function';
      const options = given ? { ...last } : {};
      const start = memory.startAt(options.defaultPath);
      if (start !== undefined) options.defaultPath = start;
      const result = await original(...(given ? args.slice(0, -1) : args.filter(Boolean)), options);
      const picked: string | undefined = result?.filePaths?.[0] ?? result?.filePath;
      if (!result?.canceled && picked) {
        memory.remember(options.properties?.includes('openDirectory') ? picked : path.dirname(picked));
      }
      return result;
    };
  };
  wrap('showOpenDialog');
  wrap('showSaveDialog');
}

/** The same folder for the save dialog of files the window itself downloads */
export function rememberDownloadFolder(session: Session, memory: FolderMemory): void {
  session.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ defaultPath: memory.startAt(item.getFilename()) });
    item.once('done', (_done, state) => {
      if (state === 'completed') memory.remember(path.dirname(item.getSavePath()));
    });
  });
}
