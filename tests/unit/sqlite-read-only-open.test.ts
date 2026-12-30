import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';

describe('SQLite Read-Only profile opens the file read-only', () => {
  let dir = '';
  let adapter: SQLiteAdapter | null = null;

  afterEach(async () => {
    await adapter?.disconnect();
    adapter = null;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const profile = (filePath: string, readOnly: boolean) =>
    ({ id: 'ro', name: 'ro', dialect: 'sqlite', filePath, database: filePath, readOnly }) as any;

  it('does not switch the file to WAL and refuses writes at the driver', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-sqlite-ro-'));
    const file = path.join(dir, 'ro.db');
    const seed = new DatabaseSync(file);
    seed.exec('CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);');
    seed.close();

    adapter = new SQLiteAdapter();
    await adapter.connect(profile(file, true));

    expect((await adapter.query('SELECT id FROM t')).rows).toEqual([{ id: 1 }]);
    await expect(adapter.query('INSERT INTO t VALUES (2)')).rejects.toThrow(/readonly/i);
    expect(fs.existsSync(`${file}-wal`)).toBe(false);
  });

  it('does not create a missing folder', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-sqlite-ro-'));
    const missing = path.join(dir, 'nope', 'ro.db');
    adapter = new SQLiteAdapter();
    await adapter.connect(profile(missing, true)).catch(() => {});
    expect(fs.existsSync(path.dirname(missing))).toBe(false);
  });
});
