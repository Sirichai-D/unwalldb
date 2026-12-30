// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { AdminDiagnosticsService } from '../../src/main/services/admin/admin-diagnostics-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: { getAllWindows: () => [] } }));

describe('managePrivilege: password logging and MySQL quoting', () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function setup(dialect: 'mysql' | 'postgres') {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-priv-'));
    const connectionManager = new ConnectionManager();
    const logger = new HistoryLogger({ customPath: path.join(tempDir, 'LogHistory.txt') });
    const logSpy = vi.spyOn(logger, 'log');
    const query = vi.fn().mockResolvedValue({ rows: [] });
    vi.spyOn(connectionManager, 'getSession').mockReturnValue({
      id: 's',
      profile: { id: 's', name: dialect, dialect },
      adapter: { query },
    } as any);
    const service = new AdminDiagnosticsService(
      connectionManager,
      new TableManager(connectionManager, logger),
      logger
    );
    return { service, query, logSpy };
  }

  for (const dialect of ['mysql', 'postgres'] as const) {
    for (const applyImmediately of [true, false]) {
      it(`${dialect}: logs '***' instead of the password (apply=${applyImmediately})`, async () => {
        const { service, query, logSpy } = setup(dialect);
        const res = await service.managePrivilege({
          sessionId: 's',
          action: 'create_user',
          privileges: [],
          username: 'bob',
          password: "Sup3r'Secret",
          applyImmediately,
        });

        const details = logSpy.mock.calls[0][0].details as string;
        expect(details).not.toContain('Sup3r');
        expect(details).toContain("'***'");
        expect(res.sql).toContain("Sup3r''Secret");
        if (applyImmediately) expect(query).toHaveBeenCalledWith(res.sql);
      });
    }
  }

  it('mysql: escapes backslash and quote in user, host and password', async () => {
    const { service } = setup('mysql');
    const res = await service.managePrivilege({
      sessionId: 's',
      action: 'create_user',
      privileges: [],
      username: "o'b\\",
      host: 'h\\',
      password: "ab\\'",
      applyImmediately: false,
    });
    expect(res.sql).toBe(
      String.raw`CREATE USER IF NOT EXISTS 'o''b\\'@'h\\' IDENTIFIED BY 'ab\\''';`
    );
  });
});
