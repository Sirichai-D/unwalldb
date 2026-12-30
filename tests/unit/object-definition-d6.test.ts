// @vitest-environment node
/**
 * D6: an existing view, routine or trigger opens as its CREATE statement and saving runs that text.
 * MySQL and PostgreSQL need throwaway servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: { getAllWindows: () => [] } }));

import { ServerObjectsService } from '../../src/main/services/objects/server-objects-service';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-d6-'));
const manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: path.join(tmp, 'store') }) });
const service = new ServerObjectsService(manager, new HistoryLogger(path.join(tmp, 'logs')));
afterAll(async () => {
  await manager.disconnectAll?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function open(profile: Partial<ConnectionProfile>, password?: string) {
  const full = { id: `d6-${Math.random()}`, name: `d6-${Math.random()}`, ...profile } as ConnectionProfile;
  const id = await manager.profileStore.saveProfile(full, password);
  const { sessionId } = await manager.connect(id, password);
  return { sessionId, run: (sql: string) => manager.getSessionFor(sessionId, full.database)!.adapter.query<any>(sql) };
}
const fromUrl = (url: string, dialect: 'mysql' | 'postgres', database: string) => {
  const u = new URL(url);
  return { dialect, host: u.hostname, port: Number(u.port), username: u.username, database };
};
async function load(sessionId: string, kind: any, name: string, database: string) {
  const res = await service.getObjectDefinitions(sessionId, kind, name, database);
  expect(res.error).toBeUndefined();
  return res.definitions;
}

describe('D6 SQLite', () => {
  const file = path.join(tmp, 'd6.db');
  let db: Awaited<ReturnType<typeof open>>;
  beforeAll(async () => {
    fs.writeFileSync(file, '');
    db = await open({ dialect: 'sqlite', filePath: file });
    await db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER)');
    await db.run('CREATE VIEW v AS SELECT id, n FROM t');
    await db.run('CREATE TRIGGER v_ins INSTEAD OF INSERT ON v BEGIN INSERT INTO t(n) VALUES (NEW.n); END');
  });

  it('saves an edited view and keeps its INSTEAD OF trigger', async () => {
    const [view] = await load(db.sessionId, 'view', 'v', 'main');
    expect(view.ddl).toContain('SELECT id, n FROM t');
    const res = await service.saveObjectDefinition(db.sessionId, view, view.ddl.replace('id, n', 'id, n * 2 AS n'));
    expect(res.error).toBeUndefined();
    await db.run('INSERT INTO v(n) VALUES (4)');
    expect((await db.run('SELECT n FROM v')).rows[0].n).toBe(8);
  });

  it('keeps the original trigger when the new text does not compile', async () => {
    const [trigger] = await load(db.sessionId, 'trigger', 'v_ins', 'main');
    const res = await service.saveObjectDefinition(db.sessionId, trigger, trigger.ddl.replace('INSERT INTO t', 'INSERT INTO missing_t ('));
    expect(res.success).toBe(false);
    expect((await load(db.sessionId, 'trigger', 'v_ins', 'main'))[0].ddl).toBe(trigger.ddl);
  });

  it('refuses text that is not a CREATE of that kind, before dropping anything', async () => {
    const [view] = await load(db.sessionId, 'view', 'v', 'main');
    const res = await service.saveObjectDefinition(db.sessionId, view, 'DELETE FROM t');
    expect(res.success).toBe(false);
    expect(await load(db.sessionId, 'view', 'v', 'main')).toHaveLength(1);
  });

  it('a read-only profile refuses to save', async () => {
    const ro = await open({ dialect: 'sqlite', filePath: file, readOnly: true });
    const [view] = await load(ro.sessionId, 'view', 'v', 'main');
    const res = await service.saveObjectDefinition(ro.sessionId, view, view.ddl);
    expect(res.error).toMatch(/Read-Only/);
    expect(await load(db.sessionId, 'trigger', 'v_ins', 'main')).toHaveLength(1);
  });
});

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;
describe.skipIf(!mysqlUrl)('D6 MySQL', () => {
  const name = 'unwalldb_r4_d6';
  let db: Awaited<ReturnType<typeof open>>;
  let root: Awaited<ReturnType<typeof open>>;
  const password = () => new URL(mysqlUrl!).password;
  beforeAll(async () => {
    root = await open(fromUrl(mysqlUrl!, 'mysql', 'mysql'), password());
    await root.run(`DROP DATABASE IF EXISTS ${name}`);
    await root.run(`CREATE DATABASE ${name}`);
    db = await open(fromUrl(mysqlUrl!, 'mysql', name), password());
    await db.run('CREATE TABLE t (id INT AUTO_INCREMENT PRIMARY KEY, n INT)');
    await db.run('CREATE VIEW v AS SELECT id, n FROM t');
    await db.run("CREATE FUNCTION f(a INT) RETURNS INT DETERMINISTIC RETURN a + 1");
    await db.run('CREATE PROCEDURE p() BEGIN SELECT 1 AS x; END');
    await db.run('CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.n = NEW.n + 1; END');
  });
  afterAll(async () => {
    await root.run(`DROP DATABASE IF EXISTS ${name}`);
  });

  it.each([
    ['view', 'v', 'AS `n`', 'AS `m`', 'SELECT COUNT(m) AS c FROM v', 0],
    ['routine', 'f', 'a + 1', 'a + 2', 'SELECT f(1) AS c', 3],
    ['routine', 'p', '1 AS x', '2 AS x', 'CALL p()', undefined],
  ])('loads, edits and saves a %s', async (kind, object, find, replace, check, expected) => {
    const [def] = await load(db.sessionId, kind, object, name);
    const res = await service.saveObjectDefinition(db.sessionId, def, def.ddl.replace(find, replace));
    expect(res.error).toBeUndefined();
    const rows = (await db.run(check)).rows;
    if (expected !== undefined) expect(Number(rows[0].c)).toBe(expected);
    expect((await load(db.sessionId, kind, object, name))[0].ddl).toContain(replace);
  });

  it('saves an edited trigger', async () => {
    const [def] = await load(db.sessionId, 'trigger', 'tr', name);
    const res = await service.saveObjectDefinition(db.sessionId, def, def.ddl.replace('NEW.n + 1', 'NEW.n + 10'));
    expect(res.error).toBeUndefined();
    await db.run('INSERT INTO t(n) VALUES (1)');
    expect((await db.run('SELECT n FROM t')).rows[0].n).toBe(11);
  });

  it.each([['routine', 'p'], ['trigger', 'tr']])('a %s whose new text fails stays as it was', async (kind, object) => {
    const [def] = await load(db.sessionId, kind, object, name);
    const res = await service.saveObjectDefinition(db.sessionId, def, def.ddl.replace('BEGIN', 'BEGIN nonsense here;'));
    expect(res.success).toBe(false);
    expect((await load(db.sessionId, kind, object, name))[0].ddl).toBe(def.ddl);
  });

  it('asks before replacing a trigger of another definer, also when the new text drops the definer', async () => {
    await db.run('CREATE DEFINER=`nobody`@`localhost` TRIGGER tr2 AFTER DELETE ON t FOR EACH ROW BEGIN END');
    const [def] = await load(db.sessionId, 'trigger', 'tr2', name);
    for (const text of [def.ddl, def.ddl.replace(/DEFINER=\S+ /, '')]) {
      expect((await service.saveObjectDefinition(db.sessionId, def, text)).confirmNeeded).toContain('nobody@localhost');
    }
    expect((await service.saveObjectDefinition(db.sessionId, def, def.ddl, true)).error).toBeUndefined();
  });

  it('keeps the grants other accounts have on a routine', async () => {
    const who = "'unwalldb_r4_d6_u'@'%'";
    await root.run(`DROP USER IF EXISTS ${who}`);
    await root.run(`CREATE USER ${who} IDENTIFIED BY 'unwalldb_r4_Pw1'`);
    try {
      await root.run(`GRANT EXECUTE ON PROCEDURE ${name}.p TO ${who}`);
      const [def] = await load(db.sessionId, 'routine', 'p', name);
      expect((await service.saveObjectDefinition(db.sessionId, def, def.ddl)).error).toBeUndefined();
      const grants = await root.run(`SELECT Proc_priv AS p FROM mysql.procs_priv WHERE User = 'unwalldb_r4_d6_u' AND Db = '${name}'`);
      expect(String(grants.rows[0]?.p)).toContain('Execute');
    } finally {
      await root.run(`DROP USER IF EXISTS ${who}`);
    }
  });

  it('refuses a new name, which would leave the original and overwrite another object', async () => {
    await db.run('CREATE VIEW w AS SELECT 1 AS one');
    const [def] = await load(db.sessionId, 'view', 'v', name);
    const [other] = await load(db.sessionId, 'view', 'w', name);
    const res = await service.saveObjectDefinition(db.sessionId, def, def.ddl.replace('VIEW `v`', 'VIEW `w`'));
    expect(res.error).toMatch(/Nothing was changed/);
    expect((await load(db.sessionId, 'view', 'w', name))[0].ddl).toBe(other.ddl);
  });

  it('a read-only profile refuses to save', async () => {
    const ro = await open({ ...fromUrl(mysqlUrl!, 'mysql', name), readOnly: true }, password());
    for (const [kind, object] of [['view', 'v'], ['routine', 'p'], ['trigger', 'tr']]) {
      const [def] = await load(ro.sessionId, kind, object, name);
      expect((await service.saveObjectDefinition(ro.sessionId, def, def.ddl)).error).toMatch(/Read-Only/);
    }
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;
describe.skipIf(!pgUrl)('D6 PostgreSQL', () => {
  const schema = 'unwalldb_r4_d6';
  const database = pgUrl ? new URL(pgUrl).pathname.slice(1) : '';
  let db: Awaited<ReturnType<typeof open>>;
  const password = () => new URL(pgUrl!).password;
  beforeAll(async () => {
    db = await open(fromUrl(pgUrl!, 'postgres', database), password());
    await db.run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.run(`CREATE SCHEMA ${schema}`);
    await db.run(`CREATE TABLE ${schema}.t (id serial PRIMARY KEY, n int)`);
    await db.run(`CREATE VIEW ${schema}.v WITH (security_barrier=true) AS SELECT id, n FROM ${schema}.t`);
    await db.run(`CREATE FUNCTION ${schema}.f(a int) RETURNS int LANGUAGE plpgsql AS $$ DECLARE b int := 1; BEGIN RETURN a + b; END $$`);
    await db.run(`CREATE FUNCTION ${schema}.f(a text) RETURNS text LANGUAGE sql AS $$ SELECT a $$`);
    await db.run(`CREATE FUNCTION ${schema}.bump() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.n := NEW.n + 1; RETURN NEW; END $$`);
    await db.run(`CREATE TRIGGER tr BEFORE INSERT ON ${schema}.t FOR EACH ROW EXECUTE FUNCTION ${schema}.bump()`);
    await db.run(`ALTER TABLE ${schema}.t DISABLE TRIGGER tr`);
  });
  afterAll(async () => {
    await db.run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  });

  it('lists each overload and saves the edited one, DECLARE included', async () => {
    const defs = await load(db.sessionId, 'routine', `${schema}.f`, database);
    expect(defs).toHaveLength(2);
    const def = defs.find((d) => d.ddl.includes('DECLARE'))!;
    const res = await service.saveObjectDefinition(db.sessionId, def, def.ddl.replace(':= 1', ':= 5'));
    expect(res.error).toBeUndefined();
    expect((await db.run(`SELECT ${schema}.f(1) AS c`)).rows[0].c).toBe(6);
  });

  it('saves a view with its options, and a trigger that stays disabled', async () => {
    const [view] = await load(db.sessionId, 'view', `${schema}.v`, database);
    expect(view.ddl).toContain('security_barrier=true');
    expect((await service.saveObjectDefinition(db.sessionId, view, view.ddl)).error).toBeUndefined();

    const [tr] = await load(db.sessionId, 'trigger', `${schema}.tr`, database);
    const res = await service.saveObjectDefinition(db.sessionId, tr, tr.ddl.replace('BEFORE INSERT', 'BEFORE INSERT OR UPDATE'));
    expect(res.error).toBeUndefined();
    const state = await db.run(`SELECT tgenabled, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = '${schema}.t'::regclass AND NOT tgisinternal`);
    expect(state.rows[0].tgenabled).toBe('D');
    expect(state.rows[0].def).toContain('OR UPDATE');
  });

  it('refuses a name in another place', async () => {
    const [view] = await load(db.sessionId, 'view', `${schema}.v`, database);
    for (const text of [view.ddl.replace(`"${schema}".`, ''), view.ddl.replace('"v"', '"w"')]) {
      expect((await service.saveObjectDefinition(db.sessionId, view, text)).error).toMatch(/Nothing was changed/);
    }
  });

  it('a trigger whose new text fails stays as it was', async () => {
    const [tr] = await load(db.sessionId, 'trigger', `${schema}.tr`, database);
    const res = await service.saveObjectDefinition(db.sessionId, tr, tr.ddl.replace('bump', 'missing'));
    expect(res.success).toBe(false);
    expect((await load(db.sessionId, 'trigger', `${schema}.tr`, database))[0].ddl).toBe(tr.ddl);
  });

  it('a read-only profile refuses to save', async () => {
    const ro = await open({ ...fromUrl(pgUrl!, 'postgres', database), readOnly: true }, password());
    for (const [kind, object] of [['view', 'v'], ['routine', 'bump'], ['trigger', 'tr']]) {
      const [def] = await load(ro.sessionId, kind, `${schema}.${object}`, database);
      expect((await service.saveObjectDefinition(ro.sessionId, def, def.ddl)).error).toMatch(/Read-Only|read-only/);
    }
  });
});
