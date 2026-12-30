// @vitest-environment node
/**
 * MySQL import into a table of a database that is not the connection's current one, and blank cells
 * into DATE / number columns on a strict server. Needs a throwaway server in UNWALLDB_TEST_MYSQL_URL;
 * only the table `w1_import_otherdb` in unwalldb_stress_tmp is created and dropped.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const URL_ = process.env.UNWALLDB_TEST_MYSQL_URL;
const DB = 'unwalldb_stress_tmp';
const TABLE = 'w1_import_otherdb';

describe.skipIf(!URL_)('MySQL import into another database', () => {
  let manager: ConnectionManager;
  let logger: HistoryLogger;
  let tempDir: string;
  let sessionId: string;
  const run = (sql: string) => manager.getSession(sessionId)!.adapter.query(sql);

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-import-otherdb-'));
    manager = new ConnectionManager();
    logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
    const u = new URL(URL_!);
    await manager.saveProfile({
      id: 'w1-import-otherdb',
      name: 'w1-import-otherdb',
      dialect: 'mysql',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: 'mysql', // the current database is not the import's database
    });
    sessionId = (await manager.connect('w1-import-otherdb')).sessionId;
    await run(`DROP TABLE IF EXISTS ${DB}.${TABLE}`);
    await run(`CREATE TABLE ${DB}.${TABLE} (id INT PRIMARY KEY, name TEXT, born DATE, amount DECIMAL(10,2))`);
  });

  afterEach(async () => {
    await run(`DROP TABLE IF EXISTS ${DB}.${TABLE}`).catch(() => undefined);
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const importCsv = (rawContent: string, mode: 'append' | 'update') =>
    new ImportWizardService(manager, logger).importData({
      sessionId,
      database: DB,
      format: 'csv',
      rawContent,
      targetTable: TABLE,
      mode,
      mappings: ['id', 'name', 'born', 'amount'].map((c) => ({ sourceField: c, targetField: c, isPrimaryKey: c === 'id' })),
      emptyStringAsNull: false,
      customLogPath: path.join(tempDir, 'LogImport.txt'),
    });

  it('adds and updates rows in the chosen database; blank DATE / number cells become NULL', async () => {
    const added = await importCsv('id,name,born,amount\n1,Ann,2024-01-05,1.5\n2,,,\n', 'append');
    expect(added.errorMessages).toEqual([]);
    expect(added.added).toBe(2);

    const updated = await importCsv('id,name,born,amount\n1,Anne,,\n', 'update');
    expect(updated.errorMessages).toEqual([]);
    expect(updated.updated).toBe(1);

    const rows = (await run(`SELECT id, name, CAST(born AS CHAR) AS born, CAST(amount AS CHAR) AS amount FROM ${DB}.${TABLE} ORDER BY id`)).rows;
    expect(rows).toEqual([
      { id: 1, name: 'Anne', born: null, amount: null },
      { id: 2, name: '', born: null, amount: null },
    ]);
  });
});
