/** B2: the Read-Only allowlist. Anything not known to only read is blocked. */
import { describe, it, expect } from 'vitest';
import { assertReadOnly } from '../../src/main/services/connection/read-only-guard';
import type { DatabaseDialect } from '../../src/shared/types/connection';

const sqlCases: [DatabaseDialect, string[], string[]][] = [
  [
    'mysql',
    [
      'SELECT * FROM t',
      '(SELECT 1) UNION (SELECT 2)',
      'SELECT id INTO @v FROM t LIMIT 1',
      "SELECT 'delete from u; drop table t' AS s -- ; DELETE FROM u",
      'WITH a AS (SELECT 1) SELECT * FROM a',
      'SHOW FULL PROCESSLIST',
      'DESCRIBE t',
      'DESC t',
      'EXPLAIN DELETE FROM u',
      'EXPLAIN ANALYZE SELECT * FROM t',
      'EXPLAIN FORMAT=JSON SELECT 1',
      'USE `shop`',
      'USE `shop`; SELECT 1',
      "SET time_zone = '+00:00'",
      'SET NAMES utf8mb4',
      'SET @a = 1',
      'SET SESSION group_concat_max_len = 100000',
      'SET FOREIGN_KEY_CHECKS = 0',
      'BEGIN',
      'START TRANSACTION',
      'COMMIT',
      'ROLLBACK TO SAVEPOINT s',
      'SAVEPOINT s',
      'RELEASE SAVEPOINT s',
      'SELECT /*!40001 SQL_NO_CACHE */ * FROM t',
      '-- only a comment',
    ],
    [
      'INSERT INTO u VALUES (1)',
      'update u set a = 1',
      'DELETE FROM u',
      'DROP TABLE u',
      'CREATE TABLE x (a int)',
      'EXPLAIN ANALYZE DELETE FROM u',
      'DESC ANALYZE DELETE u FROM u',
      "SELECT * FROM t INTO OUTFILE '/tmp/x'",
      "SELECT * FROM t INTO DUMPFILE '/tmp/x'",
      '/*!50000 DELETE FROM u */',
      '/*!99999 SELECT */ DELETE FROM u',
      '/*!99999 SELECT */ /*!50000 DELETE FROM u */',
      'WITH a AS (SELECT 1) DELETE FROM u',
      'SELECT 1; DELETE FROM u',
      'SET GLOBAL max_connections = 1',
      'SET @@global.max_connections = 1',
      'SET @a = 1, GLOBAL max_connections = 1',
      'SET PERSIST max_connections = 1',
      'SET PERSIST_ONLY max_connections = 1',
      "SET PASSWORD = 'x'",
      'SET SESSION TRANSACTION READ WRITE',
      'SET @@session.`transaction_read_only` = 0',
      'SET DEFAULT ROLE ALL TO u',
      'START TRANSACTION READ WRITE',
      'CALL p()',
      'DO SLEEP(1)',
      'ANALYZE TABLE t',
      'OPTIMIZE TABLE t',
      'LOCK TABLES t WRITE',
      'KILL 5',
      'GRANT SELECT ON *.* TO u',
      'DELIMITER $$\nSELECT 1; DELETE FROM u$$',
    ],
  ],
  [
    'postgres',
    [
      'TABLE t',
      'VALUES (1), (2)',
      'SHOW server_version',
      "SET search_path TO public",
      "SET TIME ZONE 'UTC'",
      'SET DateStyle TO ISO',
      "SET session_replication_role = 'replica'",
      'EXPLAIN (COSTS, FORMAT JSON) UPDATE u SET a = 1',
      'EXPLAIN (ANALYZE, BUFFERS) SELECT 1',
      "SELECT $$delete from u$$",
      'BEGIN ISOLATION LEVEL REPEATABLE READ',
      'END',
      'SELECT * FROM information_schema.columns WHERE column_default LIKE \'nextval(%\'',
      'SET search_path TO "Sales"',
    ],
    [
      'SELECT * INTO t2 FROM t',
      'EXPLAIN ANALYZE DELETE FROM u',
      'EXPLAIN (ANALYZE) DELETE FROM u',
      'EXPLAIN ("analyze") DELETE FROM u',
      'EXPLAIN (VERBOSE, ANALYSE true) UPDATE u SET a = 1',
      'WITH d AS (DELETE FROM u RETURNING *) SELECT * FROM d',
      "SET app.x='C:\\'; DELETE FROM u",
      'SET default_transaction_read_only = off',
      'SET "default_transaction_read_only" = off',
      'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
      'RESET default_transaction_read_only',
      "SELECT set_config('default_transaction_read_only', 'off', false)",
      "SELECT pg_catalog.\"set_config\"('a', 'b', false)",
      "SELECT nextval('s')",
      'SELECT pg_terminate_backend(1)',
      'BEGIN READ WRITE',
      "COPY (SELECT 1) TO '/tmp/x'",
      'COMMIT PREPARED \'x\'',
      'VACUUM t',
      'REFRESH MATERIALIZED VIEW v',
      'DO $$ BEGIN DELETE FROM u; END $$',
      'SELECT \'/*\', "set_config"(\'a\', \'b\', false), \'*/\'',
      "SELECT set_config/**/('default_transaction_read_only','off',false)",
      'SELECT "set_config" /* x */ (\'a\', \'b\', false)',
      'SET SESSION CHARACTERISTICS AS TRANSACTION READ/**/WRITE',
      'SET SESSION "default_transaction_isolation" TO serializable',
    ],
  ],
  [
    'sqlite',
    [
      'PRAGMA table_info("t")',
      'PRAGMA index_list(`t`)',
      'PRAGMA index_info("i")',
      'PRAGMA foreign_key_list("t")',
      'PRAGMA database_list;',
      'PRAGMA foreign_keys',
      'PRAGMA page_count;',
      'PRAGMA journal_mode;',
      'PRAGMA main.table_info(t)',
      'PRAGMA quick_check;',
      'EXPLAIN QUERY PLAN SELECT * FROM t',
      'SELECT sqlite_version() AS version;',
      'PRAGMA table_info("a(b)")',
      'PRAGMA index_list(`a=b`)',
      'PRAGMA "main".table_info("t")',
    ],
    [
      'PRAGMA foreign_keys = OFF',
      'PRAGMA journal_mode(DELETE)',
      'PRAGMA writable_schema = ON',
      'PRAGMA writable_schema',
      'PRAGMA optimize',
      'PRAGMA wal_checkpoint',
      'EXPLAIN PRAGMA journal_mode = DELETE',
      "ATTACH DATABASE 'x.db' AS x",
      'VACUUM',
      'REPLACE INTO u VALUES (1)',
      'SELECT 1; DROP TABLE u',
    ],
  ],
];

const mongo = (command: unknown) => JSON.stringify(command);

describe('Read-Only allowlist', () => {
  for (const [dialect, allowed, blocked] of sqlCases) {
    it.each(allowed)(`${dialect} allows %s`, (sql) => {
      expect(() => assertReadOnly(dialect, sql)).not.toThrow();
    });
    it.each(blocked)(`${dialect} blocks %s`, (sql) => {
      expect(() => assertReadOnly(dialect, sql)).toThrow(/Blocked by Read-Only mode/);
    });
  }

  it.each([
    { find: 't' },
    { aggregate: 't', pipeline: [{ $match: {} }], cursor: {} },
    { count: 't' },
    { distinct: 't', key: 'a' },
    { listCollections: 1 },
    { listDatabases: 1 },
    { dbStats: 1 },
    { collStats: 't' },
    { serverStatus: 1 },
    { explain: { delete: 't', deletes: [] } },
    { currentOp: true },
    { getParameter: '*' },
  ])('mongodb allows %j', (command) => {
    expect(() => assertReadOnly('mongodb', mongo(command))).not.toThrow();
  });

  it.each([
    { insert: 't', documents: [] },
    { delete: 't', deletes: [] },
    { update: 't', updates: [] },
    { drop: 't' },
    { dropDatabase: 1 },
    { createUser: 'u' },
    { killOp: 1, op: 1 },
    { findAndModify: 't' },
    { aggregate: 't', pipeline: [{ $match: {} }, { $out: 'x' }] },
    { aggregate: 't', pipeline: [{ $facet: { a: [{ $merge: 'x' }] } }] },
    { explain: { aggregate: 't', pipeline: [{ $out: 'x' }] } },
  ])('mongodb blocks %j', (command) => {
    expect(() => assertReadOnly('mongodb', mongo(command))).toThrow(/Blocked by Read-Only mode/);
  });

  it('mongodb blocks what is not a command document', () => {
    expect(() => assertReadOnly('mongodb', 'db.t.deleteMany({})')).toThrow(/Blocked by Read-Only mode/);
  });
});
