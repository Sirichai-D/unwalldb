import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFolderMemory, rememberDialogFolder, rememberDownloadFolder } from '../../src/main/dialog-folder';

describe('dialogs start in the last used folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-folder-'));
  const data = path.join(root, 'data');
  const out = path.join(root, 'out');
  fs.mkdirSync(data);
  fs.mkdirSync(out);
  const store = path.join(root, 'dialog-folder.json');
  afterEach(() => fs.rmSync(store, { force: true }));

  const patched = () => {
    const open = vi.fn(async (..._args: any[]) => ({ canceled: false, filePaths: [path.join(data, 'a.xls')] }) as any);
    const save = vi.fn(async (..._args: any[]) => ({ canceled: false, filePath: path.join(out, 'b.csv') }) as any);
    const dialog = { showOpenDialog: open, showSaveDialog: save } as any;
    rememberDialogFolder(dialog, createFolderMemory(store));
    return { dialog, open, save };
  };

  it('opens the next dialog where the last file was picked, also after a restart', async () => {
    const first = patched();
    await first.dialog.showOpenDialog({ title: 'x' });
    expect(first.open).toHaveBeenLastCalledWith({ title: 'x', defaultPath: undefined });

    const second = patched();
    const window = {};
    await second.dialog.showSaveDialog(window, { defaultPath: 'export.csv' });
    expect(second.save).toHaveBeenLastCalledWith(window, { defaultPath: path.join(data, 'export.csv') });
    await second.dialog.showOpenDialog(window, {});
    expect(second.open).toHaveBeenLastCalledWith(window, { defaultPath: out });
  });

  it('keeps a full path the caller gave, a picked folder, and nothing after Cancel', async () => {
    const { dialog, open } = patched();
    open.mockResolvedValueOnce({ canceled: false, filePaths: [out] });
    await dialog.showOpenDialog({ properties: ['openDirectory'] });
    open.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await dialog.showOpenDialog({});
    const full = path.join(data, 'kept.db');
    await dialog.showOpenDialog({ defaultPath: full });
    expect(open.mock.calls[1][0].defaultPath).toBe(out);
    expect(open.mock.calls[2][0].defaultPath).toBe(full);
  });

  it('adds options of its own to a dialog opened with a window alone', async () => {
    createFolderMemory(store).remember(out);
    const { dialog, open } = patched();
    const window = { isDestroyed: () => false };
    await dialog.showOpenDialog(window);
    expect(open).toHaveBeenLastCalledWith(window, { defaultPath: out });
  });

  it('ignores a folder that is gone', () => {
    const memory = createFolderMemory(store);
    memory.remember(path.join(root, 'deleted'));
    expect(memory.startAt('a.sql')).toBe('a.sql');
  });

  it('serves downloads from the same folder', () => {
    const memory = createFolderMemory(store);
    memory.remember(data);
    let start!: (event: unknown, item: any) => void;
    rememberDownloadFolder({ on: (_name: string, handler: any) => (start = handler) } as any, memory);
    let done!: (event: unknown, state: string) => void;
    const item = {
      getFilename: () => 'er.svg',
      getSavePath: () => path.join(out, 'er.svg'),
      setSaveDialogOptions: vi.fn(),
      once: (_name: string, handler: any) => (done = handler),
    };
    start({}, item);
    expect(item.setSaveDialogOptions).toHaveBeenCalledWith({ defaultPath: path.join(data, 'er.svg') });
    done({}, 'completed');
    expect(memory.startAt()).toBe(out);
  });
});
