// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AiProviderStore } from '../../src/main/services/ai/ai-provider-store';
import type { AiProviderInput, AiSaveResult, AiSettings } from '../../src/shared/types/ai';

const safe = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => false),
  encryptString: vi.fn((text: string) => Buffer.from([...text].reverse().join(''), 'utf8')),
  decryptString: vi.fn((data: Buffer) => [...data.toString('utf8')].reverse().join('')),
}));
vi.mock('electron', () => ({ safeStorage: safe, app: undefined }));

const KEY = 'sk-test-0000000000001234';
const KEY2 = 'sk-test-0000000000005678';
const URL_A = 'https://api.example.com/v1/chat/completions';
const URL_B = 'https://other.example.com/v1/chat/completions';
const OLLAMA_URL = 'http://localhost:11434/v1/chat/completions';
const FILES = ['ai-providers.json', 'ai-settings.json', 'ai-vault.enc'];
const fallbackKey = Buffer.alloc(32, 7);

let dir: string;
let store: AiProviderStore;

beforeEach(() => {
  safe.isEncryptionAvailable.mockReturnValue(false);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-ai-'));
  store = open();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

const open = () => new AiProviderStore({ storageDir: dir, fallbackKey });
const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
const exists = (file: string) => fs.existsSync(path.join(dir, file));
const vaultOf = (file = 'ai-vault.enc'): Record<string, string> => JSON.parse(read(file));

function ok(result: AiSaveResult) {
  if (!result.ok) throw new Error(result.error);
  return result.config;
}

function errorOf(result: AiSaveResult): string {
  if (result.ok) throw new Error('expected a failure');
  expect(result.error).not.toContain('sk-test');
  return result.error;
}

const input = (over: Partial<AiProviderInput> = {}): AiProviderInput => ({
  name: 'Remote',
  kind: 'external',
  chatUrl: URL_A,
  apiKey: KEY,
  ...over,
});

/** Saves a provider and returns its id. */
function add(over: Partial<AiProviderInput> = {}): string {
  const wanted = input(over);
  return ok(store.saveProvider(wanted)).providers.find((p) => p.name === wanted.name.trim())!.id;
}

const settings = (over: Partial<Pick<AiSettings, 'timeoutSec' | 'schemaPolicy'>> = {}) => ({
  timeoutSec: 120,
  schemaPolicy: 'selected-only' as AiSettings['schemaPolicy'],
  ...over,
});

/** Saves the timeout and policy, then makes the provider active. */
const select = (providerId: string, over: Partial<AiSettings> = {}) => {
  const { timeoutSec, schemaPolicy } = over;
  ok(store.saveSettings(settings({ ...(timeoutSec ? { timeoutSec } : {}), ...(schemaPolicy ? { schemaPolicy } : {}) })));
  return ok(store.setActive({ providerId, model: over.model ?? 'm1' }));
};

describe('defaults', () => {
  it('has the built-in Ollama row, nothing selected, and writes nothing', () => {
    const config = store.getConfig();
    expect(config.providers).toEqual([
      expect.objectContaining({
        id: 'builtin-ollama',
        name: 'Ollama (Local)',
        kind: 'local',
        chatUrl: OLLAMA_URL,
        builtin: 'ollama',
        hasKey: false,
        inUse: false,
      }),
    ]);
    expect(config.settings).toEqual({
      providerId: null,
      model: '',
      timeoutSec: 120,
      schemaPolicy: 'selected-only',
      version: 0,
    });
    expect(config.loadError).toBeUndefined();
    expect(store.resolveActiveTarget()).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('keys', () => {
  it('round-trips through the AES fallback and keeps plaintext off disk and out of snapshots', () => {
    const id = add();
    expect(vaultOf()[id]).toMatch(/^aes-gcm:/);
    for (const file of FILES.filter(exists)) expect(read(file)).not.toContain(KEY);

    const summary = store.getConfig().providers.find((p) => p.id === id)!;
    expect(summary).toMatchObject({ hasKey: true, keyLast4: '1234' });
    expect(summary).not.toHaveProperty('apiKey');
    expect(JSON.stringify(store.getConfig())).not.toContain(KEY);

    expect(open().resolveProvider(id)).toEqual({ chatUrl: URL_A, apiKey: KEY, kind: 'external' });
  });

  it('round-trips through safeStorage', () => {
    safe.isEncryptionAvailable.mockReturnValue(true);
    const id = add();
    expect(vaultOf()[id]).toMatch(/^dpapi:/);
    expect(open().resolveProvider(id)!.apiKey).toBe(KEY);
  });

  it('does not touch safeStorage in the constructor', () => {
    safe.isEncryptionAvailable.mockReturnValue(true);
    add();
    vi.clearAllMocks();
    open();
    expect(safe.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(safe.encryptString).not.toHaveBeenCalled();
    expect(safe.decryptString).not.toHaveBeenCalled();
  });

  it('shows the last four characters only for keys of 12 or more', () => {
    const short = add({ name: 'Short', apiKey: 'sk-test-001' });
    const long = add({ name: 'Long', apiKey: 'sk-test-0012' });
    const providers = store.getConfig().providers;
    expect(providers.find((p) => p.id === short)).toMatchObject({ hasKey: true });
    expect(providers.find((p) => p.id === short)).not.toHaveProperty('keyLast4');
    expect(providers.find((p) => p.id === long)!.keyLast4).toBe('0012');
  });

  it('trims the key, keeps it when blank, and replaces it when clearKey comes with a new one', () => {
    const id = add({ apiKey: `  ${KEY}\n` });
    expect(store.resolveProvider(id)!.apiKey).toBe(KEY);
    ok(store.saveProvider(input({ id, apiKey: '   ' })));
    expect(store.resolveProvider(id)!.apiKey).toBe(KEY);
    ok(store.saveProvider(input({ id, apiKey: KEY2, clearKey: true })));
    expect(store.resolveProvider(id)!.apiKey).toBe(KEY2);
    ok(store.saveProvider(input({ id, apiKey: undefined, clearKey: true })));
    expect(store.resolveProvider(id)!.apiKey).toBeUndefined();
    expect(store.getConfig().providers.find((p) => p.id === id)!.hasKey).toBe(false);
  });

  it.each(['sk-test 0000001234', 'sk-test-00\r\n00001234', 'sk-test-000000é1234'])(
    'rejects a key that cannot go in a header: %j',
    (apiKey) => {
      expect(errorOf(store.saveProvider(input({ apiKey })))).toMatch(/API key/);
      expect(fs.readdirSync(dir)).toEqual([]);
    }
  );

  it.each([
    ['replaced', (id: string) => ok(store.saveProvider(input({ id, apiKey: KEY2 })))],
    ['cleared', (id: string) => ok(store.saveProvider(input({ id, apiKey: undefined, clearKey: true })))],
    ['deleted', (id: string) => ok(store.deleteProvider(id))],
  ])('leaves no old ciphertext in the vault or its .bak once a key is %s', (_label, change) => {
    const id = add();
    add({ name: 'Second' }); // so there is a .bak that holds the first key
    const old = vaultOf()[id];
    change(id);
    expect(read('ai-vault.enc')).not.toContain(old);
    expect(read('ai-vault.enc.bak')).not.toContain(old);
  });

  it.each([
    ['damaged', 'aes-gcm:AAAA'],
    ['unknown', KEY2],
  ])('never sends a %s vault value as the key', (_label, value) => {
    const id = add();
    select(id);
    fs.writeFileSync(path.join(dir, 'ai-vault.enc'), JSON.stringify({ [id]: value }));
    store = open();
    const summary = store.getConfig().providers.find((p) => p.id === id)!;
    expect(summary.hasKey).toBe(true);
    expect(summary).not.toHaveProperty('keyLast4');
    const message = "Saved API key can't be decrypted, re-enter it";
    expect(() => store.resolveProvider(id)).toThrow(message);
    expect(() => store.resolveActiveTarget()).toThrow(message);
  });
});

describe('validation', () => {
  it.each([
    ['', /name/i],
    ['   ', /name/i],
    ['x'.repeat(61), /60/],
    ['ollama (LOCAL)', /already exists/],
  ])('rejects the name %j', (name, message) => {
    expect(errorOf(store.saveProvider(input({ name })))).toMatch(message);
  });

  it('accepts a 60 character name', () => {
    add({ name: 'x'.repeat(60) });
  });

  it.each([
    ['external', 'not a url'],
    ['external', 'http://api.example.com/v1/chat/completions'],
    ['external', 'https://api.example.com/v1'],
    ['external', `${URL_A}/`],
    ['external', `${URL_A}?`],
    ['external', `${URL_A}?k=1`],
    ['external', `${URL_A}#`],
    ['external', 'https://user:pw@api.example.com/v1/chat/completions'],
    ['internal', 'ftp://host/v1/chat/completions'],
    ['local', 'http://192.168.1.5:11434/v1/chat/completions'],
    ['local', 'http://localhost.example.com/v1/chat/completions'],
    ['local', 'http://127.example.com/v1/chat/completions'],
    ['local', 'http://127.0.0.1.example.com/v1/chat/completions'],
  ] as const)('rejects a %s URL %j', (kind, chatUrl) => {
    expect(errorOf(store.saveProvider(input({ kind, chatUrl })))).toMatch(/URL/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['local', 'http://localhost:1234/v1/chat/completions'],
    ['local', 'https://127.0.1.1/v1/chat/completions'],
    ['local', 'http://[::1]:11434/v1/chat/completions'],
    ['internal', 'http://192.168.1.5:11434/v1/chat/completions'],
    ['internal', 'https://llm.corp.example/chat/completions'],
    ['external', URL_A],
  ] as const)('accepts a %s URL %j', (kind, chatUrl) => {
    add({ kind, chatUrl });
  });

  it('rejects an unknown kind or id', () => {
    expect(errorOf(store.saveProvider(input({ kind: 'cloud' as never })))).toMatch(/type/i);
    expect(errorOf(store.saveProvider(input({ id: 'nope' })))).toMatch(/not found/);
    expect(errorOf(store.deleteProvider('nope'))).toMatch(/not found/);
  });
});

describe('changing the address', () => {
  it('needs the key again, or clearKey, when the origin changes', () => {
    const id = add();
    const move = (over: Partial<AiProviderInput>) =>
      store.saveProvider(input({ id, apiKey: undefined, chatUrl: URL_B, ...over }));
    expect(errorOf(move({}))).toBe('Re-enter the API key for the new address');
    expect(store.resolveProvider(id)).toMatchObject({ chatUrl: URL_A, apiKey: KEY });
    ok(move({ apiKey: KEY2 }));
    expect(store.resolveProvider(id)).toMatchObject({ chatUrl: URL_B, apiKey: KEY2 });
    ok(move({ chatUrl: URL_A, clearKey: true }));
    expect(store.resolveProvider(id)!.apiKey).toBeUndefined();
  });

  it('keeps the key when only the path changes', () => {
    const id = add();
    ok(store.saveProvider(input({ id, apiKey: undefined, chatUrl: 'https://api.example.com:443/v2/chat/completions' })));
    expect(store.resolveProvider(id)!.apiKey).toBe(KEY);
  });

  it.each([true, false])('never pairs a key with the wrong address when a write fails (stored key: %s)', (stored) => {
    const id = add(stored ? {} : { apiKey: undefined });
    fs.mkdirSync(path.join(dir, 'ai-providers.json.tmp'));
    errorOf(store.saveProvider(input({ id, chatUrl: URL_B, apiKey: KEY2 })));
    for (const current of [store, open()]) {
      expect(current.resolveProvider(id)).toEqual({ chatUrl: URL_A, apiKey: undefined, kind: 'external' });
    }
  });
});

describe('checking a provider before saving it', () => {
  it('uses the typed key, normalises the URL and writes nothing', () => {
    expect(store.resolveDraft(input({ name: '', chatUrl: ` ${URL_A} ` }))).toEqual({ chatUrl: URL_A, apiKey: KEY, kind: 'external' });
    expect(FILES.filter(exists)).toEqual([]);
  });

  it('uses the saved key at the same origin, and asks for it again at a new one', () => {
    const id = add();
    const snapshot = () => FILES.filter(exists).map(read);
    const before = snapshot();
    expect(store.resolveDraft(input({ id, apiKey: undefined })).apiKey).toBe(KEY);
    expect(() => store.resolveDraft(input({ id, apiKey: undefined, chatUrl: URL_B }))).toThrow(
      'Re-enter the API key for the new address'
    );
    expect(store.resolveDraft(input({ id, apiKey: KEY2, chatUrl: URL_B })).apiKey).toBe(KEY2);
    expect(store.resolveDraft(input({ id, apiKey: undefined, clearKey: true })).apiKey).toBeUndefined();
    expect(snapshot()).toEqual(before);
  });

  it('applies the same URL and kind rules as saving', () => {
    expect(() => store.resolveDraft(input({ chatUrl: 'http://api.example.com/v1/chat/completions' }))).toThrow(
      'An external provider needs an https:// URL'
    );
    expect(() => store.resolveDraft(input({ kind: 'local', chatUrl: 'http://192.168.1.50:11434/v1/chat/completions' }))).toThrow(
      /use Internal/
    );
    expect(() => store.resolveDraft(input({ chatUrl: 'https://api.example.com/v1/models' }))).toThrow('/chat/completions');
    expect(() => store.resolveDraft(input({ apiKey: 'sk test' }))).toThrow(/spaces/);
    expect(() => store.resolveDraft(input({ id: 'nope' }))).toThrow('AI provider not found');
  });
});

describe('built-in Ollama', () => {
  const builtin = (over: Partial<AiProviderInput> = {}): AiProviderInput => ({
    id: 'builtin-ollama',
    name: 'Ollama (Local)',
    kind: 'local',
    chatUrl: OLLAMA_URL,
    ...over,
  });

  it('can move to another port without a key, and stays built-in after a reload', () => {
    const chatUrl = 'http://localhost:11500/v1/chat/completions';
    ok(store.saveProvider(builtin({ chatUrl })));
    expect(open().getConfig().providers).toEqual([expect.objectContaining({ chatUrl, builtin: 'ollama' })]);
  });

  it('keeps its name and kind and cannot be deleted', () => {
    errorOf(store.saveProvider(builtin({ name: 'Mine' })));
    errorOf(store.saveProvider(builtin({ kind: 'internal' })));
    expect(errorOf(store.deleteProvider('builtin-ollama'))).toMatch(/built-in/);
  });
});

describe('settings', () => {
  it('a provider model is remembered without changing the one in use', () => {
    const id = add();
    select('builtin-ollama');
    expect(ok(store.setProviderModel({ providerId: id, model: ' remote-1 ' })).settings.version).toBe(1);
    ok(store.setProviderModel({ providerId: 'builtin-ollama', model: 'm9' }));
    expect(store.resolveActiveTarget()).toMatchObject({ providerId: 'builtin-ollama', model: 'm1', version: 1 });
    const providers = open().getConfig().providers;
    expect(providers.find((p) => p.id === id)!.model).toBe('remote-1');
    expect(providers.find((p) => p.id === 'builtin-ollama')).toMatchObject({ model: 'm9', inUse: true });
    errorOf(store.setProviderModel({ providerId: id, model: ' ' }));
    errorOf(store.setProviderModel({ providerId: 'nope', model: 'x' }));
  });

  it('Save bumps version only when the timeout or policy changes, and never changes the one in use', () => {
    select('builtin-ollama');
    expect(ok(store.saveSettings(settings())).settings.version).toBe(1);
    expect(ok(store.saveSettings(settings({ timeoutSec: 30 }))).settings.version).toBe(2);
    expect(ok(store.saveSettings(settings({ timeoutSec: 30, schemaPolicy: 'sql-only' }))).settings).toMatchObject({
      version: 3,
      timeoutSec: 30,
      schemaPolicy: 'sql-only',
      providerId: 'builtin-ollama',
      model: 'm1',
    });
  });

  it('thinking off is kept per provider, reaches the target, and leaves the version alone', () => {
    const id = add();
    select(id);
    expect(store.resolveActiveTarget()).not.toHaveProperty('thinking');
    expect(ok(store.setProviderThinking({ providerId: id, thinking: 'off' })).settings.version).toBe(1);
    expect(open().getConfig().providers.find((p) => p.id === id)!.thinking).toBe('off');
    expect(store.resolveActiveTarget()).toMatchObject({ thinking: 'off', version: 1 });
    expect(store.resolveProvider(id)).toMatchObject({ thinking: 'off' });
    // A provider save without the field keeps it
    ok(store.saveProvider(input({ id, apiKey: undefined })));
    expect(store.resolveActiveTarget()).toMatchObject({ thinking: 'off' });
    ok(store.saveProvider(input({ id, apiKey: undefined, thinking: 'default' })));
    expect(store.resolveActiveTarget()).not.toHaveProperty('thinking');
    errorOf(store.setProviderThinking({ providerId: id, thinking: 'maybe' as never }));
    errorOf(store.setProviderThinking({ providerId: 'nope', thinking: 'off' }));
    errorOf(store.saveProvider(input({ id, apiKey: undefined, thinking: 'maybe' as never })));
  });

  it('setActive bumps version every time and refuses a missing model or provider', () => {
    expect(ok(store.setActive({ providerId: 'builtin-ollama', model: ' m1 ' })).settings).toMatchObject({
      providerId: 'builtin-ollama',
      model: 'm1',
      version: 1,
    });
    expect(ok(store.setActive({ providerId: 'builtin-ollama', model: 'm1' })).settings.version).toBe(2);
    errorOf(store.setActive({ providerId: 'builtin-ollama', model: ' ' }));
    errorOf(store.setActive({ providerId: 'nope', model: 'm1' }));
    expect(open().getConfig().settings).toMatchObject({ providerId: 'builtin-ollama', model: 'm1', version: 2 });
    expect(store.getConfig().providers[0]).toMatchObject({ inUse: true, model: 'm1' });
  });

  it('loads a providers file written before models were kept per provider', () => {
    const id = add();
    select(id);
    const file = path.join(dir, 'ai-providers.json');
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify(rows.map(({ model: _m, ...p }: any) => p)));
    const config = open().getConfig();
    expect(config.loadError).toBeUndefined();
    expect(config.providers.find((p) => p.id === id)!.model).toBe('m1');
    expect(config.providers.find((p) => p.id === 'builtin-ollama')!.model).toBeUndefined();
  });

  it('resolves the active target, and null once turned off', () => {
    const id = add();
    select(id, { model: '  m2 ', timeoutSec: 30 });
    expect(store.resolveActiveTarget()).toEqual({
      providerId: id,
      providerName: 'Remote',
      kind: 'external',
      chatUrl: URL_A,
      apiKey: KEY,
      model: 'm2',
      timeoutSec: 30,
      schemaPolicy: 'selected-only',
      version: 2,
    });
    expect(ok(store.setActive({ providerId: null, model: '' })).settings).toMatchObject({
      providerId: null,
      model: '',
      version: 3,
    });
    expect(store.resolveActiveTarget()).toBeNull();
  });

  it.each([
    [{ timeoutSec: 9 }],
    [{ timeoutSec: 301 }],
    [{ timeoutSec: 10.5 }],
    [{ schemaPolicy: 'everything' as never }],
  ])('rejects %j', (over) => {
    errorOf(store.saveSettings(settings(over)));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('accepts the timeout limits', () => {
    ok(store.saveSettings(settings({ timeoutSec: 10 })));
    ok(store.saveSettings(settings({ timeoutSec: 300 })));
  });

  it('rejects all-names-local while an external provider is in use', () => {
    const id = add();
    ok(store.saveSettings(settings({ schemaPolicy: 'all-names-local' })));
    ok(store.setActive({ providerId: 'builtin-ollama', model: 'm1' }));
    ok(store.saveSettings(settings({ schemaPolicy: 'sql-only' })));
    ok(store.setActive({ providerId: id, model: 'm2' }));
    errorOf(store.saveSettings(settings({ schemaPolicy: 'all-names-local' })));
  });

  it('setActive on an external provider turns all names into selected tables', () => {
    const id = add();
    ok(store.saveSettings(settings({ schemaPolicy: 'all-names-local' })));
    expect(ok(store.setActive({ providerId: id, model: 'm2' })).settings.schemaPolicy).toBe('selected-only');
    expect(store.resolveActiveTarget()).toMatchObject({ providerId: id, schemaPolicy: 'selected-only' });
  });

  it('bumps version when the active provider url, kind or name changes, not for its key or another one', () => {
    const id = add();
    const other = add({ name: 'Other' });
    select(id);
    const version = () => open().getConfig().settings.version;

    ok(store.saveProvider(input({ id: other, name: 'Other 2' })));
    ok(store.saveProvider(input({ id, apiKey: KEY2 })));
    expect(version()).toBe(1);
    ok(store.saveProvider(input({ id, name: 'Renamed' })));
    expect(version()).toBe(2);
    ok(store.saveProvider(input({ id, name: 'Renamed', kind: 'internal' })));
    expect(version()).toBe(3);
    ok(store.saveProvider(input({ id, name: 'Renamed', kind: 'internal', chatUrl: URL_B })));
    expect(version()).toBe(4);
  });

  it('rejects turning the active provider external while all names are shared', () => {
    const id = add({ kind: 'internal' });
    select(id, { schemaPolicy: 'all-names-local' });
    errorOf(store.saveProvider(input({ id, kind: 'external' })));
    expect(store.getConfig().providers.find((p) => p.id === id)!.kind).toBe('internal');
    expect(store.getConfig().settings.version).toBe(2);
  });

  it('refuses to delete the active provider and removes the vault entry of another', () => {
    const id = add();
    const other = add({ name: 'Other' });
    select(id);
    expect(errorOf(store.deleteProvider(id))).toBe('Cannot delete the active AI provider');
    ok(store.deleteProvider(other));
    expect(Object.keys(vaultOf())).toEqual([id]);
    expect(open().getConfig().providers.map((p) => p.id)).toEqual(['builtin-ollama', id]);
  });
});

describe('damaged files', () => {
  it.each(FILES.flatMap((file) => [[file, '{ not json'], [file, '"wrong shape"']]))(
    '%s holding %j blocks every write and is left as it was',
    (file, content) => {
      const id = add();
      select(id);
      fs.writeFileSync(path.join(dir, file), content);
      const before = FILES.map(read);
      store = open();

      const { loadError } = store.getConfig();
      expect(loadError).toContain(file);
      expect(errorOf(store.saveProvider(input({ name: 'New' })))).toBe(loadError);
      expect(errorOf(store.deleteProvider(id))).toBe(loadError);
      expect(errorOf(store.saveSettings(settings()))).toBe(loadError);
      expect(errorOf(store.setActive({ providerId: id, model: 'm1' }))).toBe(loadError);
      expect(errorOf(store.setProviderModel({ providerId: id, model: 'm1' }))).toBe(loadError);
      expect(store.resolveProvider(id)).toBeNull();
      expect(store.resolveActiveTarget()).toBeNull();
      expect(FILES.map(read)).toEqual(before);
    }
  );
});
