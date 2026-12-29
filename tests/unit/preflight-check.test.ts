// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  analyzePreflight,
  type PreflightEnvironment,
  type PreflightOptions,
} from '../../src/renderer/components/query/preflight-check';
import { analyzeDangerousSql } from '../../src/renderer/components/query/safety-guardrail';

const NOW = new Date(2026, 11, 28, 10, 30, 0);
const TS = '20261228_103000';
const ENVS: PreflightEnvironment[] = ['dev', 'staging', 'prod'];
const KEEPS_DATA = 'The copy keeps the data, not indexes, constraints or triggers.';

const run = (sql: string, opts: Partial<PreflightOptions> = {}) =>
  analyzePreflight(sql, { dialect: 'mysql', environment: 'dev', rowEstimates: {}, now: NOW, ...opts });
const one = (sql: string, opts: Partial<PreflightOptions> = {}) => {
  const { findings } = run(sql, opts);
  expect(findings).toHaveLength(1);
  return findings[0];
};

describe('kinds and risk', () => {
  it.each(ENVS)('UPDATE/DELETE without WHERE is high and prompts on %s', (environment) => {
    for (const [sql, kind, phrase] of [
      ['DELETE FROM orders', 'delete', 'DELETE without WHERE'],
      ['UPDATE orders SET a = 1', 'update', 'UPDATE without WHERE'],
    ]) {
      const result = run(sql, { environment });
      expect(result.riskLevel).toBe('high');
      expect(result.shouldPrompt).toBe(true);
      expect(result.findings[0]).toMatchObject({ kind, hasWhere: false, tables: ['orders'] });
      expect(result.findings[0].warnings.join(' ')).toContain(phrase);
      expect(result.backupSql).toBe(`CREATE TABLE \`orders_bak_${TS}\` AS SELECT * FROM orders;`);
    }
  });

  it('UPDATE/DELETE with WHERE prompts on staging and prod only, backing up the same rows', () => {
    for (const sql of ['DELETE FROM t WHERE id = 1', 'UPDATE t SET a = 2 WHERE id = 1']) {
      expect(run(sql)).toMatchObject({ shouldPrompt: false, riskLevel: 'low' });
      expect(run(sql, { environment: 'staging' })).toMatchObject({ shouldPrompt: true, riskLevel: 'low' });
      expect(run(sql, { environment: 'prod' })).toMatchObject({ shouldPrompt: true, riskLevel: 'medium' });
      expect(run(sql).backupSql).toBe(`CREATE TABLE \`t_bak_${TS}\` AS\nSELECT * FROM t\nWHERE id = 1\n;`);
    }
    expect(run('DELETE FROM t WHERE id = 1', { rowEstimates: { t: 60_000 } }).riskLevel).toBe('medium');
  });

  it('does not take a subquery WHERE as the statement WHERE', () => {
    expect(one('UPDATE t SET a = (SELECT x FROM y WHERE y.id = 1)')).toMatchObject({ hasWhere: false, risk: 'high' });
  });

  it('does not take a WHERE in an executable comment as a limit', () => {
    const finding = one('DELETE FROM t /*!50000 WHERE id = 1 */');
    expect(finding).toMatchObject({ hasWhere: false, risk: 'high' });
    expect(finding.backupSql).toBe(`CREATE TABLE \`t_bak_${TS}\` AS SELECT * FROM t;`);
  });

  it('classifies by the leading verb', () => {
    expect(run("SELECT 'DROP TABLE t'; INSERT INTO t VALUES (1); CREATE TABLE d (x int)")).toEqual({
      findings: [], riskLevel: null, shouldPrompt: false, backupSql: '',
    });
    expect(one('ALTER TABLE t DROP COLUMN c').kind).toBe('alter-table');
    expect(one('DROP TEMPORARY TABLE IF EXISTS a').kind).toBe('drop-table');
    expect(run('DROP TABLE a, b').findings[0].tables).toEqual(['a', 'b']);
  });

  it.each(['VIEW v', 'INDEX i ON t', 'DATABASE shop', 'SCHEMA s', 'TRIGGER tr'])('DROP %s is drop-other', (what) => {
    const finding = one(`DROP ${what}`);
    expect(finding).toMatchObject({ kind: 'drop-other', risk: 'high', prompts: true });
    expect(finding.backupSql).toBeUndefined();
    expect(finding.warnings.join(' ')).toContain(/DATABASE|SCHEMA/.test(what) ? 'dump' : 'DDL');
  });

  it('TRUNCATE lists every table', () => {
    const finding = one('TRUNCATE TABLE ONLY a, b RESTART IDENTITY', { dialect: 'postgres' });
    expect(finding).toMatchObject({ kind: 'truncate', tables: ['a', 'b'], risk: 'high', prompts: true });
    expect(finding.backupSql).toBe(
      `CREATE TABLE "a_bak_${TS}" AS SELECT * FROM a;\n\nCREATE TABLE "b_bak_${TS}" AS SELECT * FROM b;`
    );
  });

  it.each(['ALTER TABLE IF EXISTS ONLY t ADD c int', 'ALTER TABLE ONLY IF EXISTS t ADD c int'])('%s', (sql) => {
    expect(one(sql, { dialect: 'postgres' }).tables).toEqual(['t']);
  });

  it('reads through a leading WITH and into CTE bodies', () => {
    expect(one('WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)')).toMatchObject({
      kind: 'delete', hasWhere: true, tables: ['t'],
      backupSql: `CREATE TABLE \`t_bak_${TS}\` AS SELECT * FROM t;`,
    });
    const body = one('WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d WHERE 1', { dialect: 'postgres' });
    expect(body).toMatchObject({ kind: 'delete', hasWhere: false, risk: 'high', tables: ['t'] });
    expect(body.backupSql).toBe(`CREATE TABLE "t_bak_${TS}" AS SELECT * FROM t;`);
  });

  it('EXPLAIN ANALYZE runs the statement, plain EXPLAIN does not', () => {
    const pg = { dialect: 'postgres' as const };
    expect(one('EXPLAIN ANALYZE DELETE FROM t', pg).kind).toBe('delete');
    expect(one('EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1', pg).kind).toBe('update');
    expect(run('EXPLAIN DELETE FROM t', pg).findings).toEqual([]);
  });
});

describe('large tables', () => {
  const advice = { mysql: 'LOCK=NONE', postgres: "SET lock_timeout = '5s';", sqlite: '.db file' } as const;

  it.each(['mysql', 'postgres', 'sqlite'] as const)('ALTER of a large table on %s is high everywhere', (dialect) => {
    for (const environment of ENVS) {
      const result = run('ALTER TABLE big ADD c int', { dialect, environment, rowEstimates: { big: 120_000 } });
      expect(result).toMatchObject({ riskLevel: 'high', shouldPrompt: true });
      expect(result.lockAdvice).toContain(advice[dialect]);
      expect(result.backupSql).toContain('-- Warning: about 120,000 rows');
      expect(result.findings[0].warnings).toContain('About 120,000 rows (estimate).');
      expect(result.findings[0].warnings.join(' ')).toContain('Table Lock');
      expect(result.findings[0].warnings).toContain(KEEPS_DATA);
    }
  });

  it('counts exactly 50,000 rows as large', () => {
    const at = (rows: number) => run('ALTER TABLE t ADD c int', { rowEstimates: { t: rows } });
    expect(at(49_999)).toMatchObject({ riskLevel: 'medium', shouldPrompt: false });
    expect(at(49_999).lockAdvice).toBeUndefined();
    expect(at(50_000)).toMatchObject({ riskLevel: 'high', shouldPrompt: true });
    expect(at(50_000).lockAdvice).toBeDefined();
  });

  it('adds the size notes to a WHERE backup too', () => {
    const result = run('DELETE FROM t WHERE id = 1', { rowEstimates: { t: 90_000 } });
    expect(result.backupSql.startsWith('-- Warning: about 90,000 rows')).toBe(true);
    expect(result.lockAdvice).toBeDefined();
  });

  it('ALTER with an unknown size is medium and prompts on staging', () => {
    expect(run('ALTER TABLE t ADD c int', { environment: 'staging' })).toMatchObject({ riskLevel: 'medium', shouldPrompt: true });
    expect(one('ALTER TABLE t ADD c int').warnings).toContain('Row count unknown.');
  });
});

describe('row estimates', () => {
  const rows = (sql: string, opts: Partial<PreflightOptions>) => one(sql, opts).estimatedRows;

  it('matches bare, database-qualified and PostgreSQL schema names', () => {
    const rowEstimates = { Orders: 5, 'gis.parcels': 7, t: 9 };
    expect(rows('DELETE FROM orders', { rowEstimates })).toBe(5);
    expect(rows('DELETE FROM `shop`.`Orders`', { database: 'shop', rowEstimates })).toBe(5);
    expect(rows('DELETE FROM GIS.Parcels', { dialect: 'postgres', rowEstimates })).toBe(7);
    expect(rows('DELETE FROM public.t', { dialect: 'postgres', rowEstimates })).toBe(9);
  });

  it('never assumes a size', () => {
    expect(rows('DELETE FROM `otherdb`.`t`', { database: 'shop', rowEstimates: { t: 9 } })).toBeUndefined();
    expect(rows('DELETE FROM constructor', {})).toBeUndefined();
    expect(one('DELETE FROM `otherdb`.`t`', { database: 'shop' }).backupSql).toBe(
      `CREATE TABLE \`otherdb\`.\`t_bak_${TS}\` AS SELECT * FROM \`otherdb\`.\`t\`;`
    );
  });
});

describe('backups', () => {
  const pg = { dialect: 'postgres' as const };

  it('quotes a PostgreSQL schema and table separately', () => {
    expect(one('DELETE FROM "gis"."parcels"', pg).backupSql).toBe(
      `CREATE TABLE "gis"."parcels_bak_${TS}" AS SELECT * FROM "gis"."parcels";`
    );
  });

  it('folds unquoted PostgreSQL names and keeps quoted ones', () => {
    expect(one('DELETE FROM Users', pg).backupSql).toContain(`"users_bak_${TS}"`);
    expect(one('DELETE FROM "Users"', pg).backupSql).toContain(`"Users_bak_${TS}"`);
    expect(one('DELETE FROM Users').backupSql).toContain(`\`Users_bak_${TS}\``);
  });

  it('keeps the alias and cuts RETURNING, ORDER BY and LIMIT', () => {
    expect(one('UPDATE t AS x SET a = 1 WHERE x.id = 1 RETURNING *', pg).backupSql).toBe(
      `CREATE TABLE "t_bak_${TS}" AS\nSELECT * FROM t AS x\nWHERE x.id = 1\n;`
    );
    expect(one('DELETE FROM t x WHERE x.id > 1 ORDER BY x.id LIMIT 5').backupSql).toBe(
      `CREATE TABLE \`t_bak_${TS}\` AS\nSELECT * FROM t AS x\nWHERE x.id > 1\n;`
    );
  });

  it('puts the semicolon after a trailing comment', () => {
    expect(one('DELETE FROM t WHERE id = 1 -- only one').backupSql).toContain('WHERE id = 1 -- only one\n;');
  });

  it('reads past comments and doubled quotes in a name', () => {
    expect(one('DELETE /* a */ FROM -- b\n "a""b" WHERE 1 = 1', pg)).toMatchObject({
      tables: ['a"b'], hasWhere: true,
      backupSql: `CREATE TABLE "a""b_bak_${TS}" AS\nSELECT * FROM "a""b"\nWHERE 1 = 1\n;`,
    });
  });

  it.each([
    ['mysql', 'UPDATE t PARTITION (p0) SET a = 1 WHERE id = 1'],
    ['sqlite', 'UPDATE t INDEXED BY i SET a = 1 WHERE id = 1'],
    ['sqlite', 'DELETE FROM t INDEXED BY i WHERE id = 1'],
    ['postgres', 'UPDATE t SET a = y.a FROM y WHERE y.id = t.id'],
    ['postgres', 'DELETE FROM t USING y WHERE y.id = t.id'],
    ['postgres', 'DELETE FROM t WHERE CURRENT OF c'],
  ] as const)('%s: %s takes a full copy', (dialect, sql) => {
    const finding = one(sql, { dialect });
    const q = dialect === 'mysql' ? '`' : '"';
    expect(finding.backupSql).toBe(`CREATE TABLE ${q}t_bak_${TS}${q} AS SELECT * FROM t;`);
    expect(finding.warnings.join(' ')).toContain('full copy');
  });

  it('treats UPDATE OR IGNORE and IS DISTINCT FROM as the simple form', () => {
    expect(one('UPDATE OR IGNORE t SET a = 1 WHERE b IS DISTINCT FROM 2', { dialect: 'sqlite' }).backupSql).toContain(
      'SELECT * FROM t\nWHERE b IS DISTINCT FROM 2\n;'
    );
  });

  it.each([
    'DELETE o FROM orders o JOIN c ON c.id = o.cid WHERE c.x = 1',
    'DELETE o.* FROM orders AS o, c WHERE c.id = o.cid',
    'DELETE FROM o USING orders o JOIN c ON c.id = o.cid WHERE c.x = 1',
  ])('resolves a MySQL delete alias: %s', (sql) => {
    expect(one(sql)).toMatchObject({
      tables: ['orders'],
      backupSql: `CREATE TABLE \`orders_bak_${TS}\` AS SELECT * FROM orders;`,
    });
  });

  it.each([
    'UPDATE a JOIN b ON a.id = b.id SET b.x = 1 WHERE a.id = 1',
    'UPDATE a, b SET a.x = 1',
    'DELETE a, b FROM a JOIN b ON a.id = b.id',
    'DELETE z FROM orders o WHERE 1',
    'DELETE a.*, b.* FROM a JOIN b ON a.id = b.id WHERE a.x = 1',
    'DELETE FROM a.*, b.* USING a JOIN b ON a.id = b.id',
  ])('writes no backup when the target is unclear: %s', (sql) => {
    const finding = one(sql);
    expect(finding.tables).toEqual([]);
    expect(finding.backupSql).toBeUndefined();
    expect(finding.warnings.join(' ')).toContain('No backup');
  });

  it('numbers a backup name used twice', () => {
    const { backupSql } = run('UPDATE t SET a = 1 WHERE id = 1; DELETE FROM t WHERE id = 2; TRUNCATE t');
    expect(backupSql).toContain(`\`t_bak_${TS}\``);
    expect(backupSql).toContain(`\`t_bak_${TS}_2\``);
    expect(backupSql).toContain(`\`t_bak_${TS}_3\``);
  });

  it.each([
    ['postgres', 'UPDATE t SET a = 1 WHERE id = 1; DELETE FROM public.t WHERE id = 2'],
    ['mysql', 'UPDATE t SET a = 1 WHERE id = 1; DELETE FROM shop.t WHERE id = 2'],
  ] as const)('%s: numbers a name shared by a bare and a qualified table', (dialect, sql) => {
    expect(run(sql, { dialect, database: 'shop' }).backupSql).toContain(`t_bak_${TS}_2`);
  });

  it('says a join without WHERE takes a full copy', () => {
    const finding = one('DELETE o FROM orders o JOIN c ON c.id = o.cid');
    expect(finding.warnings[0]).toBe('DELETE without WHERE can remove any row in orders.');
    expect(finding.warnings.join(' ')).toContain('full copy');
    expect(one('DELETE FROM orders').warnings.join(' ')).not.toContain('full copy');
  });

  it('keeps the name within 63 characters, bytes on PostgreSQL', () => {
    const name = (sql: string, opts: Partial<PreflightOptions> = {}) =>
      /CREATE TABLE [`"]([^`"]+)[`"]/.exec(run(sql, opts).backupSql)![1];
    const long = 'a'.repeat(63);
    expect(name(`DELETE FROM ${long}`)).toBe(`${'a'.repeat(63 - `_bak_${TS}`.length)}_bak_${TS}`);
    expect(name(`TRUNCATE ${long}; TRUNCATE ${long}`)).toHaveLength(63);
    const thai = 'ก'.repeat(30);
    const onPg = name(`DELETE FROM ${thai}`, pg);
    expect(Buffer.byteLength(onPg)).toBeLessThanOrEqual(63);
    expect(onPg.endsWith(`_bak_${TS}`)).toBe(true);
    expect(name(`DELETE FROM ${thai}`)).toBe(`${thai}_bak_${TS}`);
  });

  it('keeps each statement text and order, also after leading comments', () => {
    const result = run('  SELECT 1;\n\n-- clean\nDELETE FROM a;\n  /* x */ DELETE FROM b WHERE id = 1;');
    expect(result.findings.map((f) => f.tables[0])).toEqual(['a', 'b']);
    expect(result.findings[1].statement).toBe('/* x */ DELETE FROM b WHERE id = 1');
    expect(result.backupSql).toBe(
      `CREATE TABLE \`a_bak_${TS}\` AS SELECT * FROM a;\n\nCREATE TABLE \`b_bak_${TS}\` AS\nSELECT * FROM b\nWHERE id = 1\n;`
    );
  });
});

describe('old prod guard', () => {
  const routine = 'CREATE PROCEDURE p() BEGIN DELETE FROM t; END';

  it('flags a routine body on prod only', () => {
    expect(run(routine).findings).toEqual([]);
    expect(run(routine, { environment: 'staging' }).findings).toEqual([]);
    const finding = one(routine, { environment: 'prod' });
    expect(finding).toMatchObject({ kind: 'other', risk: 'high', prompts: true, tables: [] });
    expect(finding.warnings).toContain('DELETE without WHERE clause detected');
    expect(finding.backupSql).toBeUndefined();
  });

  it('is a subset of the findings that prompt on prod', () => {
    const corpus = [
      'DROP TABLE a', 'ALTER TABLE a DROP COLUMN b', 'TRUNCATE a', 'DELETE FROM a',
      'UPDATE a SET b = 1', 'DELETE FROM a /*!50000 WHERE 1 */', '/*!50000 DROP*/ TABLE a',
      'EXPLAIN DELETE FROM a', 'GRANT DROP ON x.* TO u', 'SELECT drop FROM t', routine,
      'PREPARE s FROM @x; DROP PREPARE s', 'WITH d AS (DELETE FROM t) SELECT 1',
    ];
    for (const sql of corpus) {
      const prompting = new Set(
        run(sql, { environment: 'prod' }).findings.filter((f) => f.prompts).map((f) => f.statement)
      );
      for (const statement of analyzeDangerousSql(sql, 'mysql').matchedStatements) {
        expect(prompting, sql).toContain(statement);
      }
    }
  });

  it('keeps MongoDB to the old guard', () => {
    const sql = 'db.users.drop(); DROP TABLE t';
    expect(run(sql, { dialect: 'mongodb' }).findings).toEqual([]);
    const result = run(sql, { dialect: 'mongodb', environment: 'prod' });
    expect(result.findings.map((f) => f.kind)).toEqual(['other', 'other']);
    expect(result.backupSql).toBe('');
  });
});

describe('speed', () => {
  it('handles 200 statements quickly', () => {
    const sql = Array.from({ length: 200 }, (_, i) => `UPDATE t${i} SET a = ${i} WHERE id = ${i};`).join('\n');
    run(sql, { environment: 'prod' });
    const started = performance.now();
    expect(run(sql, { environment: 'prod' }).findings).toHaveLength(200);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
