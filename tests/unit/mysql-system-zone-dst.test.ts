// @vitest-environment node
/**
 * A MySQL server whose time_zone is SYSTEM on a machine with daylight saving time. Needs a throwaway
 * server in UNWALLDB_TEST_MYSQL_DST_URL whose OS zone has DST, e.g.
 *   docker run -e TZ=America/New_York -e MYSQL_ROOT_PASSWORD=... -p 127.0.0.1:13307:3306 mysql:8.0
 */
import { describe, it, expect, afterAll } from 'vitest';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { readServerZone, toTargetTemporal } from '../../src/main/services/export/result-exporter';

const URL_DST = process.env.UNWALLDB_TEST_MYSQL_DST_URL;

describe.skipIf(!URL_DST)('MySQL SYSTEM time zone with DST', () => {
  const manager = new ConnectionManager();
  afterAll(() => manager.disconnectAll());

  it('converts winter and summer instants with the offset of their own season', async () => {
    const u = new URL(URL_DST!);
    await manager.saveProfile({
      id: 'w1-dst',
      name: 'w1-dst',
      dialect: 'mysql',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    });
    const session = manager.getSession((await manager.connect('w1-dst')).sessionId)!;
    expect((await session.adapter.query('SELECT @@session.time_zone AS tz')).rows[0].tz).toBe('SYSTEM');

    const zone = await readServerZone(session);
    const toWall = (v: string) =>
      toTargetTemporal(v, { type: 'TIMESTAMP', dialect: 'mysql' }, { type: 'DATETIME', dialect: 'mysql', zone });
    // What the server itself shows for these instants
    const server = (
      await session.adapter.query(
        "SELECT CAST(CONVERT_TZ('2024-01-05 12:00:00', '+00:00', 'SYSTEM') AS CHAR) AS w, CAST(CONVERT_TZ('2024-07-05 12:00:00', '+00:00', 'SYSTEM') AS CHAR) AS s"
      )
    ).rows[0];
    expect(server.w).not.toBe(server.s.replace('07-05', '01-05'));
    expect(toWall('2024-01-05 12:00:00')).toBe(server.w);
    expect(toWall('2024-07-05 12:00:00')).toBe(server.s);
  });
});
