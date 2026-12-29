import type { ActiveSession, ConnectionManager } from './connection-manager';
import { SQLiteAdapter } from './adapters/sqlite-adapter';

/**
 * A connection of its own holding one view of the data until it is closed, for dump and backup. MySQL
 * reads TIMESTAMP in UTC on it; PostgreSQL has an empty search_path, so names come with their schema.
 * MongoDB and an in-memory SQLite database keep the shared connection.
 */
export async function openSnapshot(
  connectionManager: ConnectionManager,
  session: ActiveSession,
  sessionId: string,
  database: string | undefined
): Promise<{ session: ActiveSession; close?: () => Promise<void> }> {
  const dialect = session.profile.dialect;
  if (dialect === 'sqlite' && session.adapter instanceof SQLiteAdapter) {
    const files = (await session.adapter.query('PRAGMA database_list')).rows.filter((db: any) => db.name !== 'temp');
    // an in-memory database cannot be opened a second time
    if (files.some((db: any) => !db.file)) return { session };
    const own = new SQLiteAdapter();
    await own.connect(session.profile);
    try {
      for (const { name, file } of files as { name: string; file: string }[]) {
        if (name === 'main') continue;
        await own.query(`ATTACH DATABASE '${file.replace(/'/g, "''")}' AS "${name.replace(/"/g, '""')}"`);
      }
      await own.query('BEGIN');
    } catch (err) {
      await own.disconnect();
      throw err;
    }
    return { session: { ...session, adapter: own }, close: () => own.disconnect() };
  }
  if (dialect !== 'mysql' && dialect !== 'postgres') return { session };

  const job = await connectionManager.openJobSession(sessionId, database);
  const statements =
    dialect === 'mysql'
      ? [
          // TIMESTAMP values are read in UTC, and a script or backup restores them in it
          "SET time_zone = '+00:00'",
          // a paused job stops reading its cursor: the server must not give up on it
          'SET SESSION net_write_timeout = 86400',
          'SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ',
          'START TRANSACTION WITH CONSISTENT SNAPSHOT',
        ]
      : ['SET search_path TO pg_catalog', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'];
  try {
    for (const sql of statements) await job.session.adapter.query(sql);
  } catch (err) {
    await job.close();
    throw err;
  }
  return job;
}
