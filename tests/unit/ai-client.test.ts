// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AiClient, modelsUrl, stripThinkTags } from '../../src/main/services/ai/ai-client';

const KEY = 'sk-test-0000000000001234';

interface Seen { method: string; url: string; auth?: string; body: string }
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

let server: http.Server;
let base: string;
let seen: Seen[];
let handler: Handler;

beforeEach(async () => {
  seen = [];
  handler = (_req, res) => res.end('{}');
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const json = (res: http.ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
const reply = (content: string) => ({ choices: [{ message: { role: 'assistant', content } }] });
const client = () => new AiClient({ retryDelayMs: 10 });

describe('modelsUrl', () => {
  it('swaps /chat/completions for /models', () => {
    expect(modelsUrl('http://localhost:11434/v1/chat/completions')).toBe('http://localhost:11434/v1/models');
    expect(modelsUrl('https://api.example.com/openai/chat/completions')).toBe('https://api.example.com/openai/models');
  });
});

describe('stripThinkTags', () => {
  it('removes think blocks across lines, any case', () => {
    expect(stripThinkTags('<think>\nplan\nmore\n</think>\n\nSELECT 1;')).toBe('SELECT 1;');
    expect(stripThinkTags('<THINK>a</Think>x<think>b</think>y')).toBe('xy');
  });
});

describe('AiClient.fetchModels', () => {
  it('reads OpenAI data[].id, sends the key, sorts and dedupes', async () => {
    handler = (_q, res) => json(res, 200, { data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] });
    const result = await client().fetchModels({ chatUrl: `${base}/v1/chat/completions`, apiKey: KEY });
    expect(result).toEqual({ ok: true, models: ['a', 'b'] });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/models', auth: `Bearer ${KEY}` });
  });

  it('reads Ollama models[].name and sends no Authorization without a key', async () => {
    handler = (_q, res) => json(res, 200, { models: [{ name: 'llama3.2' }] });
    const result = await client().fetchModels({ chatUrl: `${base}/v1/chat/completions` });
    expect(result.models).toEqual(['llama3.2']);
    expect(seen[0].auth).toBeUndefined();
  });

  it('points at the path when the address answers with a web page or 404', async () => {
    // A web UI at the server root answers its own HTML page for an unknown path
    handler = (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html></html>');
    };
    const page = await client().fetchModels({ chatUrl: `${base}/chat/completions` });
    expect(page.error).toMatch(/not with JSON.*check the path.*\/api\/chat\/completions/);
    handler = (_q, res) => json(res, 404, {});
    const missing = await client().fetchModels({ chatUrl: `${base}/chat/completions` });
    expect(missing.error).toMatch(/404.*check the path.*\/v1\/chat\/completions/);
  });

  it('keeps at most 500 models', async () => {
    handler = (_q, res) => json(res, 200, { data: Array.from({ length: 600 }, (_, i) => ({ id: `m${String(i).padStart(3, '0')}` })) });
    const result = await client().fetchModels({ chatUrl: `${base}/v1/chat/completions` });
    expect(result.models).toHaveLength(500);
  });

  it('reports an HTTP error without the response body or the key', async () => {
    handler = (_q, res) => json(res, 401, { error: { message: `Incorrect API key provided: ${KEY}` } });
    const result = await client().fetchModels({ chatUrl: `${base}/v1/chat/completions`, apiKey: KEY });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('401');
    expect(result.error).not.toContain('1234');
    expect(result.error).not.toContain('Incorrect');
  });
});

describe('AiClient.chatCompletion', () => {
  const call = (extra: Partial<Parameters<AiClient['chatCompletion']>[0]> = {}) =>
    client().chatCompletion({
      chatUrl: `${base}/v1/chat/completions`, apiKey: KEY, model: 'm1',
      messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, ...extra,
    });

  it('posts the model and messages with stream false and returns the content without think tags', async () => {
    handler = (_q, res) => json(res, 200, reply('<think>x</think> SELECT 1;'));
    await expect(call()).resolves.toBe('SELECT 1;');
    expect(JSON.parse(seen[0].body)).toEqual({ model: 'm1', messages: [{ role: 'user', content: 'hi' }], temperature: 0, stream: false });
  });

  it('asks for no thinking with reasoning_effort none only when thinking is off', async () => {
    handler = (_q, res) => json(res, 200, reply('SELECT 1;'));
    await call({ thinking: 'off' });
    await call({ thinking: 'default' });
    expect(JSON.parse(seen[0].body).reasoning_effort).toBe('none');
    expect(JSON.parse(seen[1].body)).not.toHaveProperty('reasoning_effort');
  });

  it('says thinking off may be the cause when the server refuses the request', async () => {
    handler = (_q, res) => json(res, 400, { error: 'unknown field reasoning_effort' });
    await expect(call({ thinking: 'off' })).rejects.toThrow('HTTP 400. This server may not accept turning thinking off: turn Think back on');
    await expect(call()).rejects.toThrow(/^The AI server returned HTTP 400$/);
  });

  it.each([400, 401, 404])('does not retry HTTP %i', async (status) => {
    handler = (_q, res) => json(res, status, {});
    await expect(call()).rejects.toThrow(String(status));
    expect(seen).toHaveLength(1);
  });

  it('retries a 500 once', async () => {
    handler = (_q, res) => (seen.length === 1 ? json(res, 500, {}) : json(res, 200, reply('ok')));
    await expect(call()).resolves.toBe('ok');
    expect(seen).toHaveLength(2);
  });

  it('gives up after the one retry', async () => {
    handler = (_q, res) => json(res, 503, {});
    await expect(call()).rejects.toThrow('503');
    expect(seen).toHaveLength(2);
  });

  it('retries a dropped connection once', async () => {
    handler = (req, res) => (seen.length === 1 ? req.socket.destroy() : json(res, 200, reply('ok')));
    await expect(call()).resolves.toBe('ok');
    expect(seen).toHaveLength(2);
  });

  it('stops on Cancel without retrying', async () => {
    handler = () => {}; // never answers
    const controller = new AbortController();
    const pending = call({ signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrow(/cancel/i);
    expect(seen).toHaveLength(1);
  });

  it('times out', async () => {
    handler = () => {};
    await expect(call({ timeoutMs: 100 })).rejects.toThrow(/timed out/i);
  });

  it('does not follow a redirect', async () => {
    handler = (_q, res) => {
      res.writeHead(302, { location: `${base}/elsewhere/chat/completions` });
      res.end();
    };
    await expect(call()).rejects.toThrow(/redirect/i);
    expect(seen.map((s) => s.url)).not.toContain('/elsewhere/chat/completions');
  });

  it('rejects an empty reply', async () => {
    handler = (_q, res) => json(res, 200, reply('<think>only thinking</think>'));
    await expect(call()).rejects.toThrow(/empty/i);
  });
});

describe('AiClient.testConnection', () => {
  const test = (kind: 'local' | 'internal' | 'external' = 'local') =>
    client().testConnection({ chatUrl: `${base}/v1/chat/completions`, apiKey: KEY, kind, model: 'm1', timeoutSec: 30 });

  it('sends only the canned prompt and reports the time', async () => {
    handler = (_q, res) => json(res, 200, reply('พร้อม'));
    const result = await test();
    expect(result.ok).toBe(true);
    expect(result.seconds).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(seen[0].body).messages).toEqual([{ role: 'user', content: 'ตอบคำว่า พร้อม' }]);
  });

  it('tests with thinking off when the provider has it off', async () => {
    handler = (_q, res) => json(res, 200, reply('พร้อม'));
    await client().testConnection({
      chatUrl: `${base}/v1/chat/completions`, kind: 'local', model: 'm1', timeoutSec: 30, thinking: 'off',
    });
    expect(JSON.parse(seen[0].body).reasoning_effort).toBe('none');
  });

  it('fails on an HTTP error without retrying', async () => {
    handler = (_q, res) => json(res, 500, {});
    const result = await test('external');
    expect(result).toMatchObject({ ok: false });
    expect(result.reason).toContain('500');
    expect(seen).toHaveLength(1);
  });

  it('fails on an empty reply', async () => {
    handler = (_q, res) => json(res, 200, reply('   '));
    const result = await test();
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/empty/i);
  });
});
