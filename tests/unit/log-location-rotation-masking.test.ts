// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ExportWizardService } from '../../src/main/services/wizard/export-wizard-service';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';
import type { ConnectionManager } from '../../src/main/services/connection/connection-manager';

let dir: string;
beforeEach(() => {
  HistoryLogger.resetInstance();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-logs-'));
});
afterEach(() => {
  HistoryLogger.resetInstance();
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = (logger: HistoryLogger, sql: string, errorMessage?: string) =>
  logger.log({ sqlOrCommand: sql, status: errorMessage ? 'ERROR' : 'SUCCESS', errorMessage });

it('writes import.log and export.log beside history.log, rotating them', async () => {
  const logger = new HistoryLogger({ logDirectory: dir });
  const manager = {} as ConnectionManager;
  fs.writeFileSync(path.join(dir, 'import.log'), Buffer.alloc(11 * 1024 * 1024, 'a'));
  fs.writeFileSync(path.join(dir, 'export.log'), Buffer.alloc(11 * 1024 * 1024, 'a'));

  await (new ImportWizardService(manager, logger) as any).appendImportLog(undefined, 't', {
    processed: 1,
    added: 1,
    updated: 0,
    deleted: 0,
    errors: 0,
  });
  (new ExportWizardService(manager, logger) as any).appendExportLog(undefined, 'exported');

  expect(fs.readFileSync(path.join(dir, 'import.log'), 'utf8')).toContain('Import [t] finished');
  expect(fs.readFileSync(path.join(dir, 'export.log'), 'utf8')).toBe('exported\n');
  expect(fs.existsSync(path.join(dir, 'import.log.1'))).toBe(true);
  expect(fs.existsSync(path.join(dir, 'export.log.1'))).toBe(true);
});

it('keeps two old files, reads across a rotation and clears them all', async () => {
  const logger = new HistoryLogger({ logDirectory: dir, maxBytes: 200 });
  for (let i = 0; i < 20; i++) await run(logger, `SELECT ${i};`);

  expect(fs.readdirSync(dir).sort()).toEqual(['history.log', 'history.log.1', 'history.log.2']);
  const recent = await logger.readRecentLogs(5);
  expect(recent.map((l) => l.split(' ').at(-1))).toEqual(['15;', '16;', '17;', '18;', '19;']);

  await logger.clearLogs();
  expect(await logger.readRecentLogs(5)).toEqual([]);
});

it('reads only the end of a large log', async () => {
  const file = path.join(dir, 'history.log');
  // Thai text, so chunk boundaries fall inside characters
  const lines = Array.from({ length: 3000 }, (_, i) => `${i} ${'ก'.repeat(100)}`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const logger = new HistoryLogger({ logDirectory: dir });
  const readFile = fs.promises.readFile;
  (fs.promises as any).readFile = () => Promise.reject(new Error('the whole file was read'));
  try {
    expect(await logger.readRecentLogs(500)).toEqual(lines.slice(-500));
    expect(await logger.readRecentLogs(5000)).toEqual(lines);
  } finally {
    (fs.promises as any).readFile = readFile;
  }
});

describe('passwords in the history log', () => {
  it.each([
    "CREATE USER 'bob'@'%' IDENTIFIED BY 's3cret'",
    "ALTER USER bob IDENTIFIED WITH mysql_native_password BY 's3cret'",
    "GRANT ALL ON *.* TO bob IDENTIFIED BY PASSWORD 's3cret'",
    "ALTER USER bob IDENTIFIED BY 'n3w' REPLACE 's3cret'",
    "SET PASSWORD FOR 'bob'@'%' = 's3cret'",
    "SET PASSWORD = PASSWORD('s3cret')",
    "CREATE ROLE bob LOGIN PASSWORD 's3cret'",
    "ALTER ROLE bob ENCRYPTED PASSWORD E'it\\'s s3cret'",
    'ALTER USER bob\n  identified by "s3cret"',
    "ALTER ROLE bob PASSWORD $pw$s3cret$pw$",
    "CREATE USER bob IDENTIFIED BY 'it''s s3cret'",
    'db.createUser({ user: "bob", pwd: "s3cret", roles: [] })',
  ])('masks %s', async (sql) => {
    const logger = new HistoryLogger({ logDirectory: dir });
    await run(logger, sql);
    await logger.log({ action: 'X', details: sql });
    const content = fs.readFileSync(logger.getLogPath(), 'utf8');
    expect(content).not.toContain('s3cret');
    expect(content).toContain("'***'");
  });

  it('masks a secret that the server error repeats', async () => {
    const logger = new HistoryLogger({ logDirectory: dir });
    await run(logger, "CREATE USER bob IDENTIFIED BY 's3cret' oops", "syntax error near ''s3cret' oops'");
    expect(fs.readFileSync(logger.getLogPath(), 'utf8')).not.toContain('s3cret');
  });

  it.each([
    "UPDATE users SET password = 'hash' WHERE name = 'password'",
    "SELECT REPLACE(name, 'a', 'b'), 'identified by' FROM t",
    'ALTER TABLE users ADD COLUMN password varchar(100)',
    "REPLACE INTO t VALUES ('x')",
  ])('leaves %s as it is', async (sql) => {
    const logger = new HistoryLogger({ logDirectory: dir });
    await run(logger, sql);
    expect(fs.readFileSync(logger.getLogPath(), 'utf8')).toContain(sql);
  });
});

it('keeps the history an earlier build wrote', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'earlier-history-'));
  fs.writeFileSync(path.join(dir, 'LogHistory.txt'), 'earlier entry\n');
  const logger = new HistoryLogger({ logDirectory: dir });
  expect(await logger.readRecentLogs()).toEqual(['earlier entry']);
  expect(fs.readdirSync(dir)).toEqual(['history.log']);
  fs.rmSync(dir, { recursive: true, force: true });
});
