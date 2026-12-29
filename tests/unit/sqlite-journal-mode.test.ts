import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';

describe('SQLite journal mode', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-mode-'));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each(['delete', 'wal'])('leaves a %s file as it is, and others can write while connected', async (mode) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${mode}.db`);
    const setup = new DatabaseSync(file);
    setup.exec(`PRAGMA journal_mode = ${mode}; CREATE TABLE t (x); INSERT INTO t VALUES (1)`);
    setup.close();

    const adapter = new SQLiteAdapter();
    await adapter.connect({ id: 'j', name: 'j', dialect: 'sqlite', filePath: file });
    await adapter.query('SELECT * FROM t');

    const other = new DatabaseSync(file);
    other.exec('INSERT INTO t VALUES (2)');
    expect((other.prepare('PRAGMA journal_mode').get() as any).journal_mode).toBe(mode);
    other.close();
    expect((await adapter.query('SELECT x FROM t')).rows).toHaveLength(2);
    await adapter.disconnect();
  });
});
