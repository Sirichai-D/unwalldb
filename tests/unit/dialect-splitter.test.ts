// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import {
  QueryExecutor,
  splitSqlStatements,
  isWriteOrDdlStatement,
  detectDangerousProductionSql,
  stripLeadingComments,
} from '../../src/main/services/query/query-executor';
import { SqlBatchExecutor, createStreamingSqlSplitter } from '../../src/main/services/dump/sql-batch-executor';
import {
  analyzeDangerousSql,
  extractStatementAtCursor,
} from '../../src/renderer/components/query/safety-guardrail';

// The dialect argument did not exist before B3; cast so this file also ran against the old code
const split = splitSqlStatements as (sql: string, dialect?: string) => string[];
const streaming = createStreamingSqlSplitter as (
  cb: (s: string) => void,
  dialect?: string
) => ReturnType<typeof createStreamingSqlSplitter>;
const isWrite = isWriteOrDdlStatement as (sql: string, dialect?: string) => boolean;
const danger = detectDangerousProductionSql as (sql: string, dialect?: string) => string | null;
const strip = stripLeadingComments as (sql: string, dialect?: string) => string;
const analyze = analyzeDangerousSql as (sql: string, dialect?: string) => { isDangerous: boolean };
const atCursor = extractStatementAtCursor as (sql: string, at: number, dialect?: string) => string;

const PG_BYPASS = "SET app.x = 'C:\\'; DELETE FROM u;";

function executorFor(dialect: string, profile: Record<string, unknown> = {}) {
  const run = vi.fn().mockResolvedValue({ rows: [], fields: [], affectedRows: 0 });
  const session = {
    sessionId: 's',
    profileId: 'p',
    profile: { id: 'p', name: 'P', dialect, ...profile },
    adapter: { dialect, query: run, queryWithCancelToken: run },
  };
  const manager = { getSession: () => session, getSessionFor: () => session } as any;
  const logger = { logSuccess: vi.fn(async () => {}), logError: vi.fn(async () => {}), append: vi.fn() } as any;
  return { executor: new QueryExecutor(manager, logger), run };
}

describe('PostgreSQL', () => {
  it("a backslash does not escape in '...'", () => {
    expect(split(PG_BYPASS, 'postgres')).toEqual(["SET app.x = 'C:\\'", 'DELETE FROM u']);
  });

  it('Read-Only blocks the hidden DELETE', async () => {
    const { executor, run } = executorFor('postgres', { readOnly: true });
    const res = await executor.execute({ sessionId: 's', sql: PG_BYPASS });
    expect(res.error).toMatch(/Read-Only/);
    expect(run).not.toHaveBeenCalled();
  });

  it('production asks before the hidden DELETE', async () => {
    const { executor, run } = executorFor('postgres', { environment: 'production' });
    const res = await executor.execute({ sessionId: 's', sql: PG_BYPASS });
    expect(res.requiresConfirmation).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it.each(['$$', '$body$'])('keeps a %s function body whole', (tag) => {
    const fn = `CREATE FUNCTION f() RETURNS int AS ${tag} BEGIN RETURN 1; END; ${tag} LANGUAGE plpgsql`;
    expect(split(`${fn}; SELECT 1;`, 'postgres')).toEqual([fn, 'SELECT 1']);
  });

  it('parameters and identifiers containing $ do not open a quote', () => {
    expect(split('SELECT $1; SELECT a$b$; SELECT $2', 'postgres')).toEqual([
      'SELECT $1',
      'SELECT a$b$',
      'SELECT $2',
    ]);
  });

  it("E'...' uses backslash escapes, an identifier ending in e does not", () => {
    expect(split("SELECT E'it\\'s; x'; SELECT 2", 'postgres')).toHaveLength(2);
    expect(split("SELECT name'C:\\'; SELECT 2", 'postgres')).toHaveLength(2);
  });

  it('# is an operator and block comments nest', () => {
    expect(split("SELECT '{\"a\":1}'::jsonb #> '{a}'; SELECT 2", 'postgres')).toHaveLength(2);
    expect(split('SELECT 1 /* a /* b */ ; still comment */; SELECT 2', 'postgres')).toHaveLength(2);
  });

  it('classifiers use the same quoting rules', () => {
    expect(isWrite("WITH x AS (SELECT 'C:\\') DELETE FROM u", 'postgres')).toBe(true);
    expect(isWrite('/* a /* b */ c */ DELETE FROM u', 'postgres')).toBe(true);
    expect(danger("DELETE FROM u /* a /* b */ WHERE */", 'postgres')).toMatch(/DELETE/);
    expect(danger("DELETE FROM u RETURNING 'C:\\' AS p, $$ WHERE $$", 'postgres')).toMatch(/DELETE/);
  });

  it('renderer helpers follow the dialect', () => {
    expect(atCursor(PG_BYPASS, PG_BYPASS.indexOf('DELETE'), 'postgres')).toBe('DELETE FROM u');
    expect(analyze("UPDATE t SET p = 'C:\\'; SELECT * FROM t WHERE id = 1", 'postgres').isDangerous).toBe(true);
  });
});

describe('MySQL', () => {
  it('-- needs whitespace to start a comment', () => {
    expect(split('SELECT 1--1; SELECT 2')).toEqual(['SELECT 1--1', 'SELECT 2']);
    expect(split('SELECT 1 ---\n; SELECT 2')).toHaveLength(2);
    expect(split('SELECT 1 --')).toEqual(['SELECT 1 --']);
  });

  it('keeps a leading version comment when stripping', () => {
    expect(strip('-- x\n/*!40101 SET NAMES utf8 */', 'mysql')).toBe('/*!40101 SET NAMES utf8 */');
    expect(split('/*!40101 SET NAMES utf8 */; SELECT 1')).toHaveLength(2);
  });

  it('the editor sends a version comment to the server', async () => {
    const { executor, run } = executorFor('mysql');
    await executor.execute({ sessionId: 's', sql: '/*!40101 SET NAMES utf8 */;' });
    expect(run.mock.calls[0]?.[0]).toBe('/*!40101 SET NAMES utf8 */');
  });

  it('a version comment the server skips is not an error', async () => {
    const { executor, run } = executorFor('mysql');
    run.mockRejectedValueOnce(Object.assign(new Error('Query was empty'), { code: 'ER_EMPTY_QUERY' }));
    const res = await executor.execute({ sessionId: 's', sql: '/*!99999 SET @x = 1 */; SELECT 1' });
    expect(res.success).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([
    '/*!50000 DELETE FROM u */',
    '/*M!100100 DELETE FROM u */',
    '/*!50000 DROP*/ TABLE t',
  ])('classifies the body of %s', (sql) => {
    expect(isWrite(sql, 'mysql')).toBe(true);
    expect(danger(sql, 'mysql')).not.toBeNull();
    expect(analyze(sql, 'mysql').isDangerous).toBe(true);
  });

  it('Read-Only and production see inside version comments', async () => {
    const sql = '/*!50000 DELETE FROM u */';
    const ro = executorFor('mysql', { readOnly: true });
    expect((await ro.executor.execute({ sessionId: 's', sql })).error).toMatch(/Read-Only/);
    const prod = executorFor('mysql', { environment: 'production' });
    expect((await prod.executor.execute({ sessionId: 's', sql })).requiresConfirmation).toBe(true);
    expect(ro.run).not.toHaveBeenCalled();
    expect(prod.run).not.toHaveBeenCalled();
  });

  it('EXPLAIN refuses DDL hidden in a version comment', async () => {
    const { executor, run } = executorFor('mysql');
    const res = await executor.explain({ sessionId: 's', sql: '/*!50000 DROP TABLE t */' });
    expect(res.error).toMatch(/only supports/);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('SQLite', () => {
  it('has no backslash escapes and quotes identifiers with []', () => {
    expect(split("SELECT 'C:\\'; SELECT 2", 'sqlite')).toHaveLength(2);
    expect(split('SELECT [a;b] FROM t; SELECT 2', 'sqlite')).toHaveLength(2);
  });
});

describe('Execute SQL File', () => {
  it('runs a PostgreSQL $$ function as one statement', async () => {
    const sent: string[] = [];
    const manager = {
      getSessionFor: () => ({
        profile: { dialect: 'postgres' },
        adapter: { query: async (sql: string) => void sent.push(sql) },
      }),
    } as any;
    const batch = new SqlBatchExecutor(manager, { append: vi.fn() } as any);
    const fn = 'CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql';
    const res = await batch.executeSqlFile({ sessionId: 's', sqlContent: `${fn};\n` });
    expect(res.success).toBe(true);
    expect(sent).toEqual([fn]);
  });
});

describe('MySQL DELIMITER in the editor', () => {
  it('sends a procedure as one statement', () => {
    const body = 'CREATE PROCEDURE p() BEGIN SELECT 1; END';
    expect(split(`DELIMITER //\n${body}//\nDELIMITER ;`, 'mysql')).toEqual([body]);
  });
});

async function stream(sql: string, dialect: string, sizes: () => number): Promise<string[]> {
  const out: string[] = [];
  const splitter = streaming((s) => void out.push(s), dialect);
  for (let i = 0; i < sql.length; ) {
    const n = sizes();
    await splitter.feed(sql.slice(i, i + n));
    i += n;
  }
  await splitter.flush();
  return out;
}

describe('streaming splitter', () => {
  it('re-runs a PostgreSQL dump value ending in a backslash', async () => {
    const dump = "INSERT INTO t VALUES ('C:\\');\nINSERT INTO t VALUES ('b');\n";
    expect(await stream(dump, 'postgres', () => 1000)).toHaveLength(2);
  });

  const corpus = [
    "SELECT 'a;\\' ; SELECT \"q;\"\"\" ; SELECT `b;```;",
    "SELECT E'x\\';y'; SELECT $tag$ ; $ta$ ; $tag$; SELECT $1, a$b$;",
    'SELECT 1--1; SELECT 2 -- c;\n; SELECT 3 # h;\n; SELECT 4 #> x;',
    'SELECT /* a /* b; */ c; */ 5; SELECT [x;y]; /*!50000 SELECT 6 */; /*M!1 SELECT 7 */;',
    'SELECT $$$a;b$$; SELECT 8 ---\n;',
    'DELIMITER //\nSELECT 1; SELECT 2//\nDELIMITER ;\nSELECT 9;',
    'SELECT \'unterminated ; \\',
  ].join('\n');

  it.each(['mysql', 'postgres', 'sqlite'])('matches the whole-string split at any chunking (%s)', async (d) => {
    // Comment-only pieces are dropped by splitSqlStatements and filtered by the batch executor
    const executable = (list: string[]) => list.filter((s) => strip(s, d).length > 0);
    for (const script of [corpus, ...corpus.split('\n'), 'SELECT 1 /* open ;', 'SELECT $ta']) {
      const expected = split(script, d);
      expect(executable(await stream(script, d, () => 1))).toEqual(expected);
      let seed = 7;
      for (let run = 0; run < 25; run++) {
        const sizes = () => 1 + ((seed = (seed * 48271) % 2147483647) % 9);
        expect(executable(await stream(script, d, sizes))).toEqual(expected);
      }
    }
  });
});

describe('text the server may skip cannot hide a statement or supply a WHERE', () => {
  it.each(['/*!99999 SELECT 1 */ DELETE FROM u', '/*M!100100 SELECT 1 */ DELETE FROM u'])(
    'Read-Only: %s',
    (sql) => {
      expect(isWrite(sql, 'mysql')).toBe(true);
    }
  );

  it.each([
    'DELETE FROM u /*!99999 WHERE id=1 */',
    '/*!50000 DELETE*/ FROM u /*!99999 WHERE 1 */',
    '/*!99999 SELECT 1 */ DELETE FROM u',
    'UPDATE u SET a = 1 /*!99999 WHERE id=1 */',
    'DELETE FROM u /*!99999 ON DELETE */',
  ])('production: %s', (sql) => {
    expect(danger(sql, 'mysql')).not.toBeNull();
    expect(analyze(sql, 'mysql').isDangerous).toBe(true);
  });

  it('no row limit is appended to a DELETE behind a skipped SELECT', async () => {
    const { executor, run } = executorFor('mysql');
    await executor.execute({ sessionId: 's', sql: '/*!99999 SELECT 1 */ DELETE FROM u WHERE a', limit: 10 });
    expect(run.mock.calls[0]?.[0]).not.toMatch(/LIMIT/);
  });

  it('harmless version comments stay harmless', () => {
    expect(isWrite('/*!40101 SET NAMES utf8 */', 'mysql')).toBe(false);
    expect(isWrite('SELECT /*!40001 SQL_NO_CACHE */ * FROM t', 'mysql')).toBe(false);
    expect(danger('DELETE /*!40001 QUICK */ FROM u WHERE id = 1', 'mysql')).toBeNull();
  });

  it.each(['sqlite', 'mysql', 'postgres'])('an unclosed comment holds no WHERE (%s)', (d) => {
    expect(danger('DELETE FROM u /* WHERE', d)).not.toBeNull();
    expect(analyze('DELETE FROM u /* WHERE', d).isDangerous).toBe(true);
  });
});

describe('BEGIN ... END in a routine without DELIMITER', () => {
  const whole = (routine: string, dialect = 'mysql') =>
    expect(split(`${routine};\nSELECT 2;`, dialect)).toEqual([routine, 'SELECT 2']);

  it('keeps a procedure with nested IF, CASE and LOOP whole', () => {
    whole(`CREATE PROCEDURE p(x INT)
BEGIN
  IF (x > 0) THEN
    CASE x WHEN 1 THEN SELECT 1; ELSE SELECT 2; END CASE;
  END IF;
  l: LOOP
    LEAVE l;
  END LOOP l;
  WHILE x > 0 DO SET x = x - 1; END WHILE;
  REPEAT SET x = x + 1; UNTIL x > 3 END REPEAT;
  BEGIN SELECT 3; END;
END`);
  });

  it('IF EXISTS, IF() and REPEAT() need no END', () => {
    whole(`CREATE TRIGGER IF NOT EXISTS tr BEFORE INSERT ON t FOR EACH ROW
BEGIN
  DROP TEMPORARY TABLE IF EXISTS x;
  SET NEW.a = IF(NEW.b, REPEAT('x', 3), 'y');
END`);
  });

  it('two CASE expressions separated by a comma are not END CASE', () => {
    whole(`CREATE FUNCTION f(a INT) RETURNS INT
BEGIN
  SET @v = CASE a WHEN 1 THEN 2 END, @w = CASE a WHEN 2 THEN 3 END /* c */ ;
  RETURN CASE WHEN a THEN @v END;
END`);
  });

  it('reads a quoted DEFINER and skips END in strings, comments and qualified names', () => {
    whole(`CREATE OR REPLACE DEFINER=\`root\`@\`localhost\` PROCEDURE p()
-- END;
BEGIN
  SELECT 'END;', \`end\`, t.end, @end FROM t; # END;
  /* END; */ SELECT 1;
END`);
    whole("create definer = 'u'@'%' event e ON SCHEDULE EVERY 1 DAY DO BEGIN SELECT 1; SELECT 2; END");
    whole('CREATE DEFINER=CURRENT_USER() PROCEDURE p() BEGIN SELECT 1; END');
  });

  it('keeps a SQLite trigger with CASE whole', () => {
    whole(
      `CREATE TEMP TRIGGER tr AFTER UPDATE ON t WHEN CASE new.a WHEN 1 THEN 1 END
BEGIN
  UPDATE u SET begin = 1, b = CASE WHEN new.a THEN 1 ELSE 2 END;
  DELETE FROM v;
END`,
      'sqlite'
    );
  });

  it('splits the same when fed one character at a time', async () => {
    const routine = 'CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW BEGIN CASE a WHEN 1 THEN SET @x = 1; END CASE; END';
    const out = await stream(`${routine};\nSELECT 2;`, 'mysql', () => 1);
    expect(out).toEqual([routine, 'SELECT 2']);
  });

  // Regression guards: these already passed before routine bodies were tracked
  it('still splits transactions and statements that are not routines', () => {
    expect(split('BEGIN; INSERT INTO t VALUES (1); COMMIT;')).toHaveLength(3);
    expect(split('BEGIN WORK; SELECT 1; COMMIT;', 'sqlite')).toHaveLength(3);
    expect(split('START TRANSACTION; SELECT 1;')).toHaveLength(2);
    expect(split('CREATE DEFINER=a@b VIEW v AS SELECT event FROM begin; SELECT 1;')).toHaveLength(2);
    expect(split('CREATE TABLE procedure_log (begin INT); SELECT 1;')).toHaveLength(2);
  });
});
