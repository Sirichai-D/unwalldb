// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { DatabaseManager } from '../../src/main/services/database/database-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

describe('SQLite ATTACH with quotes in path and alias', () => {
  let tempDir: string;
  let connectionManager: ConnectionManager;
  let sessionId: string;

  afterEach(async () => {
    await connectionManager.disconnect(sessionId);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("attaches a file under O'Brien with a quote in the alias", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-attach-'));
    const dbDir = path.join(tempDir, "O'Brien");
    fs.mkdirSync(dbDir);
    const logger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    connectionManager = new ConnectionManager();
    const manager = new DatabaseManager(connectionManager, logger);
    await connectionManager.profileStore.saveProfile({
      id: 'attach-quote',
      name: 'attach',
      dialect: 'sqlite',
      filePath: ':memory:',
    });
    sessionId = (await connectionManager.connect('attach-quote')).sessionId;

    const res = await manager.attachDatabase(sessionId, path.join(dbDir, 'a.db'), 'my"alias');

    expect(res.error).toBeUndefined();
    const session = connectionManager.getSession(sessionId)!;
    expect(session.databases).toContain('my"alias');
    const list = await session.adapter.query<any>('PRAGMA database_list');
    const attached = list.rows.find((r) => r.name === 'my"alias');
    expect(attached?.file).toContain("O'Brien");
  });
});
