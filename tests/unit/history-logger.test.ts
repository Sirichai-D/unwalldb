// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

describe('Unit: HistoryLogger Suite', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_logs');
  const testLogFile = 'TestHistory.txt';
  const fullLogPath = path.join(testLogsDir, testLogFile);

  beforeEach(() => {
    if (fs.existsSync(testLogsDir)) {
      fs.rmSync(testLogsDir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    if (fs.existsSync(testLogsDir)) {
      fs.rmSync(testLogsDir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it('creates log directory and file automatically', async () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    await logger.logSuccess('session_1', 'mysql', 15, 'CREATE DATABASE `test_db`;');

    expect(fs.existsSync(testLogsDir)).toBe(true);
    expect(fs.existsSync(fullLogPath)).toBe(true);
    const content = fs.readFileSync(fullLogPath, 'utf8');
    expect(content).toContain('[STATUS: SUCCESS]');
    expect(content).toContain('(Duration: 15ms)');
    expect(content).toContain('CREATE DATABASE `test_db`;');
  });

  it('formats command execution entry according to standard specification', () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    const fixedDate = new Date('2026-11-12T14:30:00.000Z');
    const formatted = logger.formatEntry({
      timestamp: fixedDate,
      sessionOrProfile: 'prod_cluster_01',
      dialect: 'postgres',
      status: 'SUCCESS',
      durationMs: 42,
      sqlOrCommand: 'CREATE DATABASE "analytics";',
    });

    const expectedRegex = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[prod_cluster_01\] \[postgres\] \[STATUS: SUCCESS\] \(Duration: 42ms\) CREATE DATABASE "analytics";\n$/;
    expect(expectedRegex.test(formatted)).toBe(true);
  });

  it('appends -- Error: suffix when status is ERROR', async () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    await logger.logError(
      'staging_session',
      'mysql',
      8,
      'CREATE DATABASE `dup_db`;',
      'Database already exists (code 1007)'
    );

    const content = fs.readFileSync(fullLogPath, 'utf8');
    expect(content).toContain('[STATUS: ERROR]');
    expect(content).toContain('-- Error: Database already exists (code 1007)');
  });

  it('formats audit action entries matching the safe drop workflow specification', async () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    await logger.log({
      action: 'DROP_DATABASE',
      database: 'sample_db',
      environment: 'production',
      user: 'admin',
      status: 'SUCCESS',
      details: 'Double-confirmation verified; database removed from cluster.',
    });

    const content = fs.readFileSync(fullLogPath, 'utf8');
    expect(content).toContain('[SUCCESS]');
    expect(content).toContain('ACTION=DROP_DATABASE');
    expect(content).toContain('DB=sample_db');
    expect(content).toContain('ENV=production');
    expect(content).toContain('USER=admin');
    expect(content).toContain('DETAILS="Double-confirmation verified; database removed from cluster."');
  });

  it('safely serializes concurrent writes without character interleaving', async () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    const writePromises: Promise<void>[] = [];
    const count = 30;

    for (let i = 0; i < count; i++) {
      writePromises.push(
        logger.logSuccess(`session_${i}`, 'sqlite', i, `SELECT ${i};`)
      );
    }

    await Promise.all(writePromises);

    const recent = await logger.readRecentLogs(100);
    expect(recent.length).toBe(count);

    // Verify all entries are intact and formatted properly
    for (let i = 0; i < count; i++) {
      const match = recent.some((line) => line.includes(`session_${i}`) && line.includes(`SELECT ${i};`));
      expect(match).toBe(true);
    }
  });

  it('reads recent logs and clears logs properly', async () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    await logger.logSuccess('s1', 'mysql', 10, 'SELECT 1;');
    await logger.logSuccess('s2', 'postgres', 20, 'SELECT 2;');
    await logger.logSuccess('s3', 'sqlite', 30, 'SELECT 3;');

    const logs = await logger.readRecentLogs(2);
    expect(logs.length).toBe(2);
    expect(logs[0]).toContain('SELECT 2;');
    expect(logs[1]).toContain('SELECT 3;');

    await logger.clearLogs();
    const emptyLogs = await logger.readRecentLogs();
    expect(emptyLogs.length).toBe(0);
  });

  it('tolerates file system write failures gracefully without unhandled exceptions', async () => {
    const logger = new HistoryLogger({
      logDirectory: testLogsDir,
      logFileName: testLogFile,
    });

    // Spy on console.error
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Mock appendFile to reject
    vi.spyOn(fs.promises, 'appendFile').mockRejectedValueOnce(new Error('Disk I/O error'));

    // Should not throw or crash
    await expect(
      logger.logSuccess('session_crash', 'mysql', 5, 'SELECT fail;')
    ).resolves.not.toThrow();

    expect(consoleSpy).toHaveBeenCalled();
  });
});
