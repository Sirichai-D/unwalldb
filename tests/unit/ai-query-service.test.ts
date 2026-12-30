// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { AiClient } from '../../src/main/services/ai/ai-client';
import { AiQueryService, parseAiReply, redactError } from '../../src/main/services/ai/ai-query-service';

vi.mock('electron', () => ({ dialog: {}, BrowserWindow: { getAllWindows: () => [] } }));

describe('AiQueryService', () => {
  let dir: string;
  let adapter: SQLiteAdapter;
  let profile: any;
  let target: any;
  let fetchFn: ReturnType<typeof vi.fn>;
  let reply: string;
  let service: AiQueryService;
  let tableManager: TableManager;
  let resolveActiveTarget: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-aiq-'));
    profile = { id: 'p', name: 'lite', dialect: 'sqlite', filePath: path.join(dir, 'a.db') };
    adapter = new SQLiteAdapter();
    await adapter.connect(profile);
    await adapter.query('CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL)');
    const connectionManager = { getSessionFor: (id: string) => (id === 's' ? { id, profile, adapter } : undefined) } as any;
    tableManager = new TableManager(connectionManager, new HistoryLogger({ customPath: path.join(dir, 'log.txt') }));
    target = {
      providerId: 'x', providerName: 'Ollama', kind: 'local', chatUrl: 'http://127.0.0.1:1/v1/chat/completions',
      apiKey: 'sk-test-0000000000001234', model: 'm1', timeoutSec: 30, schemaPolicy: 'selected-only', version: 3,
    };
    reply = '{"sql":"SELECT * FROM orders","explanation":"all"}';
    fetchFn = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: reply } }] })));
    resolveActiveTarget = vi.fn(() => target);
    service = new AiQueryService({
      providerStore: { resolveActiveTarget } as any,
      aiClient: new AiClient({ fetchFn: fetchFn as any, retryDelayMs: 1 }),
      connectionManager,
      tableManager,
    });
  });

  afterEach(async () => {
    await adapter.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const req = (over: Record<string, unknown> = {}) =>
    ({ requestId: 'r1', sessionId: 's', settingsVersion: 3, selectedTables: ['orders'], mode: 'text-to-sql', prompt: 'ยอดขายรวม', ...over }) as any;
  const sent = () => JSON.parse((fetchFn.mock.calls[0][1] as any).body);

  it('asks the active provider once and returns the SQL, marked read-only', async () => {
    const res = await service.ask(req());
    expect(res).toMatchObject({
      ok: true, sql: 'SELECT * FROM orders', explanation: 'all', isWriteOrDestructive: false,
      providerName: 'Ollama', providerKind: 'local', model: 'm1', attachedTables: ['orders'],
    });
    expect(sent().messages).toHaveLength(2);
    expect(sent().model).toBe('m1');
  });

  it('sends reasoning_effort none when the provider has thinking off, and nothing otherwise', async () => {
    await service.ask(req());
    expect(sent()).not.toHaveProperty('reasoning_effort');
    target = { ...target, thinking: 'off' };
    await service.ask(req({ requestId: 'r2' }));
    expect(JSON.parse((fetchFn.mock.calls[1][1] as any).body).reasoning_effort).toBe('none');
  });

  it('previews exactly what ask would send, without sending it', async () => {
    const preview = await service.previewPayload(req());
    expect(fetchFn).not.toHaveBeenCalled();
    await service.ask(req());
    if (!preview.ok) throw new Error(preview.error);
    expect(sent().messages.map((m: any) => m.content)).toEqual([preview.preview.systemPrompt, preview.preview.userPrompt]);
    expect(preview.preview).toMatchObject({ providerName: 'Ollama', model: 'm1', effectivePolicy: 'selected-only', attachedTables: ['orders'] });
    expect(preview.preview.systemPrompt).toContain('SQLite');
  });

  it('words the dialect and takes it from the session', async () => {
    for (const [dialect, expected] of [['mysql', 'backticks'], ['postgres', '"schema"."table"']] as const) {
      profile.dialect = dialect;
      const preview = await service.previewPayload(req({ selectedTables: [] }));
      if (!preview.ok) throw new Error(preview.error);
      expect(preview.preview.systemPrompt).toContain(expected);
    }
    profile.dialect = 'mongodb';
    expect(await service.ask(req())).toMatchObject({ ok: false, error: expect.stringContaining('SQL') });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('applies the prod limit from the session profile', async () => {
    target.kind = 'external';
    target.schemaPolicy = 'referenced-and-selected';
    profile.environment = 'production';
    const preview = await service.previewPayload(req({ selectedTables: [], currentSql: 'SELECT * FROM orders' }));
    expect(preview).toMatchObject({ ok: true, preview: { effectivePolicy: 'selected-only', attachedTables: [] } });
  });

  it('refuses when there is no provider, no model, changed settings or an unreadable key', async () => {
    const both = async (error: string, over = {}) => {
      expect(await service.ask(req(over))).toEqual({ ok: false, error });
      expect(await service.previewPayload(req(over))).toEqual({ ok: false, error });
    };
    await both('AI settings changed: review them and send again', { settingsVersion: 2 });
    target.model = '';
    await both('Choose a model in AI Settings');
    target = null;
    await both('No AI provider is set up: open AI Settings');
    resolveActiveTarget.mockImplementation(() => { throw new Error("Saved API key can't be decrypted, re-enter it"); });
    await both("Saved API key can't be decrypted, re-enter it");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('does not try another provider when the call fails, and never returns the key', async () => {
    fetchFn.mockImplementation(async () => new Response('sk-test-0000000000001234', { status: 401 }));
    const res = await service.ask(req());
    expect(res.ok).toBe(false);
    expect(res.error).toContain('401');
    expect(JSON.stringify(res)).not.toContain('sk-test');
    expect(resolveActiveTarget).toHaveBeenCalledTimes(1);
  });

  it('cancels before the HTTP call when stopped during the schema read', async () => {
    const real = tableManager.listObjects.bind(tableManager);
    vi.spyOn(tableManager, 'listObjects').mockImplementation(async (...args) => {
      service.cancelRequest('r1');
      return real(...args);
    });
    expect(await service.ask(req())).toEqual({ ok: false, cancelled: true });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('cancels a running HTTP call', async () => {
    fetchFn.mockImplementation((_url: string, init: any) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      service.cancelRequest('r1');
    }));
    expect(await service.ask(req())).toEqual({ ok: false, cancelled: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('answers a failed schema read with a fixed message', async () => {
    vi.spyOn(tableManager, 'getTableSchema').mockRejectedValue(new Error('ECONNREFUSED db.corp C:\\secret\\a.db'));
    const expected = { ok: false, error: 'Could not read the table structure' };
    expect(await service.ask(req())).toEqual(expected);
    expect(await service.previewPayload(req())).toEqual(expected);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('records no metadata call for sql-only', async () => {
    target.schemaPolicy = 'sql-only';
    const list = vi.spyOn(tableManager, 'listObjects');
    const schema = vi.spyOn(tableManager, 'getTableSchema');
    expect((await service.ask(req({ currentSql: 'SELECT * FROM orders' }))).ok).toBe(true);
    expect(list).not.toHaveBeenCalled();
    expect(schema).not.toHaveBeenCalled();
  });

  it('masks passwords and redacts the error before sending', async () => {
    await service.ask(req({
      mode: 'fix-error',
      sql: "CREATE USER bob IDENTIFIED BY 'Sup3rSecret'; SELECT emial FROM orders",
      errorMessage: "Unknown column 'emial' for 'root'@'db.corp' at 10.1.2.3:3306, Duplicate entry 'bob@x.com'",
    }));
    const user = sent().messages[1].content;
    expect(user).toContain("Unknown column 'emial'");
    expect(user).not.toMatch(/Sup3rSecret|root|db\.corp|10\.1\.2\.3|bob@x/);
    fetchFn.mockClear();
    await service.ask(req({ prompt: "set password 'Sup3rSecret'" }));
    expect(sent().messages[1].content).not.toContain('Sup3rSecret');
  });

  it('rejects an oversized question or SQL, and cuts a long error', async () => {
    expect((await service.ask(req({ prompt: 'a'.repeat(4001) }))).error).toContain('4,000');
    expect((await service.ask(req({ mode: 'fix-error', sql: 'a'.repeat(20001), errorMessage: 'e' }))).error).toContain('20,000');
    expect(fetchFn).not.toHaveBeenCalled();
    await service.ask(req({ mode: 'fix-error', sql: 'SELECT 1', errorMessage: 'z'.repeat(5000) }));
    expect(sent().messages[1].content).not.toContain('z'.repeat(2001));
  });

  it('writes at most 30 explain lines, with coarse rows for an external provider', async () => {
    const explainNodes = Array.from({ length: 40 }, (_, i) => ({ operation: `Seq Scan ${i}`, target: 'orders', isFullScan: true, rows: 125000 }));
    const explain = { mode: 'explain-optimize', sql: 'SELECT * FROM orders', explainNodes };
    let preview = await service.previewPayload(req(explain));
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview.userPrompt).toContain('Seq Scan 29 orders [FULL SCAN] rows~125000');
    expect(preview.preview.userPrompt).not.toContain('Seq Scan 30');
    target.kind = 'external';
    preview = await service.previewPayload(req(explain));
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview.userPrompt).toContain('rows~large (>100k)');
    expect(preview.preview.userPrompt).not.toContain('125000');
  });

  it('pre-flight review sends the masked SQL and the tables it names, and asks for a rollback', async () => {
    const preview = await service.previewPayload(
      req({ mode: 'preflight-review', selectedTables: ['orders'], sql: "DELETE FROM orders WHERE total < 0; ALTER USER a IDENTIFIED BY 'Sup3rSecret'", currentSql: 'DELETE FROM orders' })
    );
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview.systemPrompt).toMatch(/rollback/i);
    expect(preview.preview.userPrompt).toContain('DELETE FROM orders');
    expect(preview.preview.userPrompt).not.toContain('Sup3rSecret');
    expect(preview.preview.attachedTables).toEqual(['orders']);
    expect((await service.ask(req({ mode: 'preflight-review', sql: 'a'.repeat(20001) }))).error).toContain('20,000');
  });

  it.each([
    ['UPDATE orders SET total = 0', true],
    ['DELETE FROM orders', true],
    ['DROP TABLE orders', true],
    ['ALTER TABLE orders ADD x int', true],
    ['WITH a AS (SELECT 1) DELETE FROM orders', true],
    ['SELECT * FROM orders', false],
  ])('marks %s as write=%s', async (sql, expected) => {
    reply = JSON.stringify({ sql, explanation: 'e' });
    expect((await service.ask(req())).isWriteOrDestructive).toBe(expected);
  });

  it('leaves the write mark unset without SQL', async () => {
    reply = 'DROP TABLE orders would remove it.';
    const res = await service.ask(req());
    expect(res).toMatchObject({ ok: true, explanation: reply });
    expect(res.sql).toBeUndefined();
    expect(res.isWriteOrDestructive).toBeUndefined();
  });

  const turn = (over: Record<string, unknown> = {}) => ({
    mode: 'text-to-sql', prompt: 'first question', reply: { sql: 'SELECT 1', explanation: 'one' }, ...over,
  });
  const chat = (turns: unknown, summary?: unknown) => ({ history: { turns, summary } });
  /** The last request's messages, and the ones between system and user */
  const askSent = async (over: Record<string, unknown>) => {
    fetchFn.mockClear();
    const res = await service.ask(req(over));
    expect(res).toMatchObject({ ok: true });
    const messages: { role: string; content: string }[] = sent().messages;
    return { res, messages, system: messages[0].content, history: messages.slice(1, -1), user: messages[messages.length - 1].content };
  };

  describe('conversation history', () => {
    it('sends the turns in order between system and user, and previews the same', async () => {
      const over = chat([
        turn(),
        turn({ mode: 'fix-error', sql: 'SELECT x', errorMessage: 'no such column: x', prompt: undefined, reply: { explanation: 'two' } }),
        turn({ mode: 'explain-optimize', sql: 'SELECT 3', prompt: undefined, reply: { suggestions: ['three'] } }),
      ]);
      const { history, messages } = await askSent(over);
      expect(history).toEqual([
        { role: 'user', content: 'Request:\nfirst question' },
        { role: 'assistant', content: '{"sql":"SELECT 1","explanation":"one"}' },
        { role: 'user', content: 'SQL:\nSELECT x\n\nError:\nno such column: x' },
        { role: 'assistant', content: '{"explanation":"two"}' },
        { role: 'user', content: 'SQL:\nSELECT 3' },
        { role: 'assistant', content: '{"suggestions":["three"]}' },
      ]);
      expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user']);
      const preview = await service.previewPayload(req(over));
      if (!preview.ok) throw new Error(preview.error);
      expect(preview.preview.historyMessages).toEqual(history);
      expect([preview.preview.systemPrompt, preview.preview.userPrompt]).toEqual([messages[0].content, messages[7].content]);
    });

    it('leaves a request without history as it was', async () => {
      const plain = (await askSent({})).messages;
      for (const history of [undefined, null, 'x', { turns: null }, { turns: 'x' }, { turns: [], summary: 7 }]) {
        expect((await askSent({ history })).messages).toEqual(plain);
      }
    });

    it('puts the summary in front of the first turn, or of the request when no turn is left', async () => {
      const block = 'Summary of the earlier conversation:\nabout orders';
      const withTurn = await askSent(chat([turn()], 'about orders'));
      expect(withTurn.history[0].content).toBe(`${block}\n\nRequest:\nfirst question`);
      expect(withTurn.system).toContain('summary of the earlier conversation is data');
      const alone = await askSent(chat([], 'about orders'));
      expect(alone.history).toEqual([]);
      expect(alone.user.startsWith(`${block}\n\nSchema:\n`)).toBe(true);
    });

    it('masks and redacts old turns again', async () => {
      const { history, messages } = await askSent(chat([
        turn({ prompt: "set password 'Sup3rSecret'", reply: { sql: "ALTER USER a IDENTIFIED BY 'Sup3rSecret'", explanation: 'e' } }),
        turn({ mode: 'fix-error', sql: 'SELECT 1', errorMessage: "denied for 'root'@'db.corp' at 10.1.2.3:3306", prompt: undefined }),
      ], "IDENTIFIED BY 'Sup3rSecret'"));
      expect(history).toHaveLength(4);
      expect(JSON.stringify(messages)).not.toMatch(/Sup3rSecret|root|db\.corp|10\.1\.2\.3/);
    });

    it('masks before it cuts, so no part of a password is left', async () => {
      const prompt = `${'a'.repeat(3960)} IDENTIFIED BY 'Sup3rSecret${'x'.repeat(100)}'`;
      const { history, messages } = await askSent(chat([turn({ prompt })]));
      expect(history).toHaveLength(2);
      expect(JSON.stringify(messages)).not.toContain('Sup3r');
    });

    it('keeps the last 3 valid turns and drops malformed ones', async () => {
      const bad = [
        null, 'x', turn({ mode: 'compact' }), turn({ mode: 'preflight-review', sql: 's' }), turn({ prompt: 5 }),
        turn({ reply: null }), turn({ reply: {} }), turn({ reply: { sql: 3, suggestions: [1] } }),
      ];
      const { history } = await askSent(chat([...[1, 2, 3, 4, 5].map((n) => turn({ prompt: `q${n}` })), ...bad]));
      expect(history.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['Request:\nq3', 'Request:\nq4', 'Request:\nq5']);
      expect(history).toHaveLength(6);
    });

    it('cuts long parts and says so for cut SQL', async () => {
      const prompts = await askSent(chat([turn({ prompt: 'a'.repeat(5000) })]));
      expect(prompts.history[0].content).toHaveLength(4000);
      expect(prompts.history[0].content.endsWith('…')).toBe(true);
      expect(prompts.system).not.toContain('[cut]');
      const sql = await askSent(chat([turn({ reply: { sql: `SELECT '${'"'.repeat(5000)}'`, explanation: 'e'.repeat(100) } })]));
      expect(sql.history[1].content.length).toBeLessThanOrEqual(4000);
      expect(JSON.parse(sql.history[1].content).sql.endsWith('… [cut]')).toBe(true);
      expect(sql.system).toContain('[cut]');
      const prose = await askSent(chat([turn({ reply: { sql: 'SELECT 1', explanation: 'e'.repeat(5000), suggestions: ['s'] } })]));
      expect(JSON.parse(prose.history[1].content)).toMatchObject({ sql: 'SELECT 1', explanation: expect.stringMatching(/e…$/) });
      expect(prose.history[1].content.length).toBeLessThanOrEqual(4000);
    });

    it('keeps the error of a long fix-error turn, redacted against the SQL that is left', async () => {
      const sql = `SELECT ${'a'.repeat(5000)} FROM 'secretvalue'`;
      const { history } = await askSent(chat([turn({ mode: 'fix-error', sql, errorMessage: "bad value 'secretvalue' here", prompt: undefined })]));
      expect(history[0].content).toContain('… [cut]\n\nError:\nbad value');
      expect(history[0].content).not.toContain('secretvalue');
      expect(history[0].content.length).toBeLessThanOrEqual(4000);
    });

    it('drops the oldest turns to stay within 12,000 characters, and cuts the summary', async () => {
      const long = (n: number) => turn({ prompt: `q${n}${'a'.repeat(3500)}`, reply: { explanation: 'b'.repeat(1000) } });
      const { history } = await askSent(chat([long(1), long(2), long(3)], 's'.repeat(2000)));
      expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(history[0].content).toContain('Request:\nq2');
      expect(history[0].content).toContain(`${'s'.repeat(1499)}…\n\n`);
      expect(history.reduce((sum, m) => sum + m.content.length, 0)).toBeLessThanOrEqual(12_000);
    });

    it('pre-flight review ignores history', async () => {
      const { messages } = await askSent({ mode: 'preflight-review', sql: 'DELETE FROM orders', ...chat([turn()], 'about orders') });
      expect(messages).toHaveLength(2);
      expect(JSON.stringify(messages)).not.toContain('about orders');
    });
  });

  describe('compact', () => {
    const compact = (over: Record<string, unknown> = {}) => ({
      mode: 'compact', previousSummary: 'earlier work', turns: [1, 2, 3, 4].map((n) => turn({ prompt: `q${n}` })), ...over,
    });
    beforeEach(() => {
      reply = '{"explanation":"new summary"}';
    });

    it('sends the old summary and every turn, without any schema read', async () => {
      target.schemaPolicy = 'all-names-local';
      const list = vi.spyOn(tableManager, 'listObjects');
      const { res, messages, user } = await askSent(compact(chat([turn({ prompt: 'ignored' })])));
      expect(messages).toHaveLength(2);
      expect(user.startsWith('Summary so far:\nearlier work\n\n')).toBe(true);
      expect(user).toContain('User: Request:\nq1\nAssistant: {"sql":"SELECT 1","explanation":"one"}');
      expect(user).toContain('q4');
      expect(user).not.toMatch(/ignored|Schema:/);
      expect(res).toEqual({ ok: true, providerName: 'Ollama', providerKind: 'local', model: 'm1', explanation: 'new summary', attachedTables: [] });
      const preview = await service.previewPayload(req(compact()));
      expect(preview).toMatchObject({ ok: true, preview: { effectivePolicy: 'all-names-local', attachedTables: [], historyMessages: [] } });
      expect(list).not.toHaveBeenCalled();
    });

    it('reports the external limit on the policy', async () => {
      target.kind = 'external';
      target.schemaPolicy = 'all-names-local';
      expect(await service.previewPayload(req(compact()))).toMatchObject({ preview: { effectivePolicy: 'selected-only' } });
    });

    it('takes the explanation, or the whole prose, capped, and never SQL', async () => {
      reply = JSON.stringify({ sql: 'DROP TABLE orders', explanation: 'x'.repeat(2000), suggestions: ['s'] });
      const long = await service.ask(req(compact()));
      expect(long.explanation).toHaveLength(1500);
      expect(long).not.toHaveProperty('sql');
      expect(long).not.toHaveProperty('suggestions');
      expect(long).not.toHaveProperty('isWriteOrDestructive');
      reply = 'We sum orders:\n```sql\nSELECT SUM(total) FROM orders\n```';
      expect((await service.ask(req(compact()))).explanation).toBe(reply);
    });

    it('keeps JSON that does not parse, as small models send it', async () => {
      reply = '{"explanation":"line one\nline two"}';
      expect(await service.ask(req(compact()))).toMatchObject({ ok: true, explanation: reply });
    });

    it.each(['', '{"explanation":""}', '{"sql":"SELECT 1"}', '```json\n{"sql":"SELECT 1"}\n```'])('refuses an empty summary: %j', async (empty) => {
      reply = empty;
      expect(await service.ask(req(compact()))).toMatchObject({ ok: false });
    });

    it('refuses without a valid turn, with changed settings, and stops', async () => {
      expect(await service.ask(req(compact({ turns: [null] })))).toEqual({ ok: false, error: 'Nothing to summarize' });
      expect(await service.ask(req(compact({ turns: 'x' })))).toEqual({ ok: false, error: 'Nothing to summarize' });
      expect(await service.ask(req(compact({ settingsVersion: 2 })))).toMatchObject({ ok: false, error: expect.stringContaining('settings changed') });
      expect(fetchFn).not.toHaveBeenCalled();
      fetchFn.mockImplementation((_url: string, init: any) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        service.cancelRequest('r1');
      }));
      expect(await service.ask(req(compact()))).toEqual({ ok: false, cancelled: true });
    });

    const maximal = (n: number) => turn({ prompt: `q${n}${'a'.repeat(5000)}`, reply: { explanation: 'b'.repeat(5000) } });

    it('fits 3 turns and a summary of the largest size', async () => {
      const { user } = await askSent(compact({ previousSummary: 's'.repeat(2000), turns: [1, 2, 3].map(maximal) }));
      for (const n of [1, 2, 3]) expect(user).toContain(`q${n}a`);
      expect(user).toContain(`${'s'.repeat(1499)}…`);
      expect(user.length).toBeGreaterThan(25_000);
      expect(user.length).toBeLessThanOrEqual(26_000);
    });

    it('refuses 4 turns of the largest size instead of dropping one', async () => {
      const request = req(compact({ turns: [1, 2, 3, 4].map(maximal) }));
      const refused = { ok: false, error: 'Too much to summarize at once' };
      expect(await service.ask(request)).toEqual(refused);
      expect(await service.previewPayload(request)).toEqual(refused);
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });

  it('has no path to running a query', () => {
    const folder = path.resolve(__dirname, '../../src/main/services/ai');
    for (const file of fs.readdirSync(folder)) {
      expect(fs.readFileSync(path.join(folder, file), 'utf8')).not.toContain('query-executor');
    }
  });
});

describe('parseAiReply', () => {
  const json = '{"sql":"SELECT 1","explanation":"one","suggestions":["a",2]}';
  it.each([
    ['raw JSON', json],
    ['a json fence', `Here:\n\`\`\`json\n${json}\n\`\`\``],
    ['an object inside prose', `Here ${json} done`],
  ])('reads %s', (_name, text) => {
    expect(parseAiReply(text)).toEqual({ sql: 'SELECT 1', explanation: 'one', suggestions: ['a'] });
  });

  it('reads a sql fence, keeping the text around it, even with braces inside', () => {
    expect(parseAiReply("Use this:\n```sql\nSELECT '{}'\n```\nok")).toEqual({ sql: "SELECT '{}'", explanation: 'Use this:\n\nok' });
  });

  it('never takes prose as SQL', () => {
    expect(parseAiReply('SELECT the rows you need')).toEqual({ explanation: 'SELECT the rows you need' });
  });
  it('reads JSON a small model broke with raw line breaks and unescaped quotes', () => {
    const text = '```json\n{\n  "explanation": "คำสั่งนี้ JOIN สองตาราง\n**การวิเคราะห์:**\n1. ใช้ index "index_cardID" แล้ว",\n' +
      '  "suggestions": ["ตรวจว่า `personx`.`ID` เป็น Primary Key", "ใช้ EXPLAIN\nดูแผน"],\n' +
      '  "sql": "SELECT a.ID FROM `arablex_234` a JOIN `personx` p ON a.CARDID = p.ID"\n}\n```';
    expect(parseAiReply(text)).toEqual({
      explanation: 'คำสั่งนี้ JOIN สองตาราง\n**การวิเคราะห์:**\n1. ใช้ index "index_cardID" แล้ว',
      suggestions: ['ตรวจว่า `personx`.`ID` เป็น Primary Key', 'ใช้ EXPLAIN\nดูแผน'],
      sql: 'SELECT a.ID FROM `arablex_234` a JOIN `personx` p ON a.CARDID = p.ID',
    });
  });

  it('reads broken JSON with a bad escape, in any key order', () => {
    expect(parseAiReply('{"sql": "SELECT 1", "explanation": "a\\_b\\nc"}')).toEqual({ sql: 'SELECT 1', explanation: 'a\\_b\nc' });
  });
});

describe('redactError', () => {
  const sql = 'SELECT emial FROM userz';
  it.each([
    ["Unknown column 'emial' in 'field list'", "Unknown column 'emial' in '…'"],
    ['relation "userz" does not exist', 'relation "userz" does not exist'],
    ['relation "Userz" does not exist', "relation '…' does not exist"],
    ["Duplicate entry 'bob@x.com' for key 'users.email'", "Duplicate entry '…' for key '…'"],
    ["Duplicate entry 'O'Brien' for key 'k'", "Duplicate entry '…' for key '…'"],
    ['invalid input syntax for type integer: "a b"', "invalid input syntax for type integer: '…'"],
    ['Key (email)=(a)b@x.com) already exists.', 'Key (email)=(…) already exists.'],
    ['Failing row contains (1, bob, 42).', 'Failing row contains (…).'],
    ["Access denied for user 'root'@'10.0.0.5' (using password: YES)", "Access denied for user '…' (using password: YES)"],
    ["Can't connect to MySQL server on 'db.corp' (111)", "Can't connect to MySQL server on '…' (111)"],
    ['cannot open C:\\Program Files\\x\\data.db', "cannot open '…'"],
    ['could not open file /var/lib/pg data/x.csv', "could not open file '…'"],
    ['connect ECONNREFUSED 10.1.2.3:5432', "connect ECONNREFUSED '…'"],
    ['connect to db-host:3306 failed', "connect to '…' failed"],
    ['getaddrinfo ENOTFOUND db.internal.corp', "getaddrinfo ENOTFOUND '…'"],
    ['refused by fe80::1ff:fe23:4567:890a here', "refused by '…' here"],
    ["value N'hidden' rejected", "value '…' rejected"],
    ["unterminated 'secret stuff", "unterminated '…'"],
    ["near 'emial FROM userz' at line 1", "near 'emial FROM userz' at line 1"],
    ["near 'x = 'topsecret'' at line 1", "near '…' at line 1"],
    [
      'fails (`shop`.`userz`, CONSTRAINT `fk` FOREIGN KEY (`emial`) REFERENCES `customers` (`id`))',
      "fails ('…'.`userz`, CONSTRAINT '…' FOREIGN KEY (`emial`) REFERENCES '…' ('…'))",
    ],
    ['unterminated `hidden_table', "unterminated '…'"],
  ])('%s', (message, expected) => {
    expect(redactError(message, sql)).toBe(expected);
  });
});
