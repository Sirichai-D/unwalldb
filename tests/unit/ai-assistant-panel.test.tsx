import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { estimateTokens } from '../../src/renderer/components/ai/AiPayloadPreviewDialog';
import { AiAssistantPanel, type AiAssistantPanelProps } from '../../src/renderer/components/ai/AiAssistantPanel';
import { resetAiAck } from '../../src/renderer/components/ai/ai-ack-state';
import type { AiQueryResponse } from '../../src/shared/types/ai';

const URL_CLOUD = 'https://api.example.com/v1/chat/completions';

const ai = () => window.unwalldbApi.ai;
const byId = (id: string) => screen.getByTestId(id);
const click = (id: string) => fireEvent.click(byId(id));
const type = (value: string) => fireEvent.change(byId('ai-prompt'), { target: { value } });
const asked = (n = 0) => vi.mocked(ai().ask).mock.calls[n][0];

async function useProvider(active: 'ollama' | 'cloud' = 'ollama') {
  if (active === 'cloud') await ai().saveProvider({ name: 'Cloud', kind: 'external', chatUrl: URL_CLOUD });
  await ai().setActive({ providerId: active === 'cloud' ? 'ai-2' : 'builtin-ollama', model: 'llama3.2' });
}

function makeProps(over: Partial<AiAssistantPanelProps> = {}): AiAssistantPanelProps {
  return {
    sessionId: 's1',
    database: 'shop',
    dialect: 'mysql',
    environment: 'dev',
    tables: ['orders', 'users'],
    getEditorSql: () => 'SELECT 1;\nSELECT * FROM orders;',
    getTargetSql: () => '  SELECT * FROM orders  ',
    getExplainNodes: () => undefined,
    onApply: vi.fn(),
    onOpenSettings: vi.fn(),
    onClose: vi.fn(),
    fixRequest: null,
    hidden: false,
    ...over,
  };
}

async function open(over: Partial<AiAssistantPanelProps> = {}) {
  const props = makeProps(over);
  const view = render(<AiAssistantPanel {...props} />);
  await screen.findByTestId('ai-prompt');
  return { props, update: (next: Partial<AiAssistantPanelProps>) => view.rerender(<AiAssistantPanel {...props} {...next} />), view };
}

async function send(text = 'all orders') {
  type(text);
  click('ai-send');
}

/** ask() that answers only when the test says so */
function holdAsk() {
  let resolve!: (r: AiQueryResponse) => void;
  vi.mocked(ai().ask).mockImplementation(() => new Promise<AiQueryResponse>((r) => (resolve = r)));
  return (r: AiQueryResponse) => act(async () => resolve(r));
}

const fix = { id: 1, sql: 'SELEC 1', errorMessage: 'syntax error near SELEC', sessionId: 's1', database: 'shop' };

beforeEach(() => resetAiAck());

describe('AiAssistantPanel: states', () => {
  it('says MongoDB is not supported', async () => {
    await useProvider();
    render(<AiAssistantPanel {...makeProps({ dialect: 'mongodb' })} />);
    expect(await screen.findByTestId('ai-mongo')).toHaveTextContent('MySQL, PostgreSQL, SQLite');
    expect(screen.queryByTestId('ai-prompt')).toBeNull();
  });

  it('invites to set up a provider, and follows the config-changed event', async () => {
    const props = makeProps();
    render(<AiAssistantPanel {...props} />);
    await screen.findByTestId('ai-setup');
    click('ai-open-settings');
    expect(props.onOpenSettings).toHaveBeenCalled();

    await useProvider();
    act(() => void window.dispatchEvent(new Event('unwalldb:ai-config-changed')));
    expect(await screen.findByTestId('ai-prompt')).toBeInTheDocument();
    expect(byId('ai-badge')).toHaveTextContent('Ollama (Local) · llama3.2');
  });

  it('marks an external provider and re-reads the config when shown again', async () => {
    await useProvider();
    const { update } = await open();
    expect(byId('ai-badge')).not.toHaveClass('ai-badge-external');

    update({ hidden: true });
    expect(byId('ai-panel')).toHaveAttribute('hidden');
    await useProvider('cloud');
    update({ hidden: false });
    await waitFor(() => expect(byId('ai-badge')).toHaveClass('ai-badge-external'));
  });

  it('cannot send without a connection', async () => {
    await useProvider();
    await open({ sessionId: '' });
    type('x');
    expect(byId('ai-send')).toBeDisabled();
    expect(byId('ai-explain')).toBeDisabled();
    expect(byId('ai-preview')).toBeDisabled();
  });

  it('attaches at most 10 tables and clears them when the database changes', async () => {
    await useProvider();
    const tables = Array.from({ length: 12 }, (_, i) => `t${i}`);
    const { update } = await open({ tables });
    for (let i = 0; i < 10; i++) {
      fireEvent.change(byId('ai-table-search'), { target: { value: `t${i}` } });
      fireEvent.click(screen.getByRole('option', { name: `Attach t${i}` }));
    }
    expect(byId('ai-table-count')).toHaveTextContent('10/10');
    expect(byId('ai-table-search')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove t0' }));
    expect(byId('ai-table-count')).toHaveTextContent('9/10');

    update({ database: 'other' });
    expect(byId('ai-table-count')).toHaveTextContent('0/10');
  });
});

describe('AiAssistantPanel: compose, model and width', () => {
  it('Enter sends, Shift+Enter and an IME composition do not', async () => {
    await useProvider();
    await open();
    type('all orders');
    fireEvent.keyDown(byId('ai-prompt'), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(byId('ai-prompt'), { key: 'Enter', isComposing: true });
    expect(ai().ask).not.toHaveBeenCalled();
    fireEvent.keyDown(byId('ai-prompt'), { key: 'Enter' });
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(1));
  });

  it('Send and Stop are icons with names, and Think sits just before Send', async () => {
    await useProvider();
    await open();
    expect(screen.getByRole('button', { name: 'Send' })).toBe(byId('ai-send'));
    expect(byId('ai-send').textContent).toBe('');
    expect(byId('ai-think-toggle').nextElementSibling).toBe(byId('ai-send'));
  });

  it('the model badge lists the models of the provider in use and puts the one picked in use', async () => {
    await useProvider();
    await open();
    click('ai-badge');
    expect(ai().fetchModels).toHaveBeenCalledWith('builtin-ollama');
    const select = (await screen.findByTestId('ai-model-select')) as HTMLSelectElement;
    expect(select.value).toBe('llama3.2');
    fireEvent.change(select, { target: { value: 'qwen2.5-coder' } });
    await waitFor(() => expect(ai().setActive).toHaveBeenCalledWith({ providerId: 'builtin-ollama', model: 'qwen2.5-coder' }));
    await waitFor(() => expect((byId('ai-model-select') as HTMLSelectElement).value).toBe('qwen2.5-coder'));
  });

  it('shows why the models could not be listed', async () => {
    await useProvider();
    vi.mocked(ai().fetchModels).mockResolvedValueOnce({ ok: false, models: [], error: 'HTTP 401' });
    await open();
    click('ai-badge');
    expect(await screen.findByTestId('ai-model-error')).toHaveTextContent('HTTP 401');
    expect(byId('ai-badge')).toHaveTextContent('Ollama (Local) · llama3.2');
  });

  it('resizes from the left edge with the keyboard, remembers it, and double-click resets it', async () => {
    window.localStorage.removeItem('unwalldb:ai-panel-width');
    Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true });
    await useProvider();
    const { view } = await open();
    expect(byId('ai-panel').style.width).toBe('360px');
    fireEvent.keyDown(byId('ai-resize-handle'), { key: 'ArrowLeft' });
    expect(byId('ai-panel').style.width).toBe('400px');
    expect(window.localStorage.getItem('unwalldb:ai-panel-width')).toBe('400');
    view.unmount();
    await open();
    expect(byId('ai-panel').style.width).toBe('400px');
    for (let i = 0; i < 20; i++) fireEvent.keyDown(byId('ai-resize-handle'), { key: 'ArrowRight' });
    expect(byId('ai-panel').style.width).toBe('280px');
    fireEvent.doubleClick(byId('ai-resize-handle'));
    expect(byId('ai-panel').style.width).toBe('360px');
  });
});

describe('AiAssistantPanel: add table and answers', () => {
  it('lists every matching table, and arrow keys with Enter attach one', async () => {
    await useProvider();
    const tables = Array.from({ length: 80 }, (_, i) => `t${String(i).padStart(2, '0')}`);
    await open({ tables });
    const search = byId('ai-table-search');
    act(() => search.focus());
    expect(screen.queryAllByRole('option')).toHaveLength(80);

    fireEvent.change(search, { target: { value: '7' } });
    expect(screen.queryAllByRole('option').map((o) => o.textContent)).toEqual(
      ['t07', 't17', 't27', 't37', 't47', 't57', 't67', 't70', 't71', 't72', 't73', 't74', 't75', 't76', 't77', 't78', 't79']
    );
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'Attach t17' })).toHaveAttribute('aria-selected', 'true');
    expect(search).toHaveAttribute('aria-activedescendant', 'ai-table-option-1');
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    // wraps to the last
    expect(screen.getByRole('option', { name: 'Attach t79' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Remove t79' })).toBeInTheDocument();
    expect((search as HTMLInputElement).value).toBe('');

    // Enter with nothing highlighted takes the first match
    fireEvent.change(search, { target: { value: '5' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Remove t05' })).toBeInTheDocument();
  });

  it('shows **bold** as bold and copies the whole answer as plain text', async () => {
    await useProvider();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    vi.mocked(ai().ask).mockResolvedValueOnce({
      ok: true, providerName: 'Ollama (Local)', providerKind: 'local', model: 'llama3.2', isWriteOrDestructive: false,
      attachedTables: [], explanation: 'JOIN สองตาราง\n**การวิเคราะห์:** ดี', suggestions: ['ใช้ **EXPLAIN**'], sql: 'SELECT 1',
    });
    await open();
    await send();
    const card = await screen.findByTestId('ai-card');
    await waitFor(() => expect(card.querySelector('strong')).toHaveTextContent('การวิเคราะห์:'));
    expect(card).not.toHaveTextContent('**');
    // The last item of the actions row, after Insert at Cursor and Replace All
    const row = byId('ai-copy-answer').parentElement!;
    expect(row).toHaveClass('ai-card-actions');
    expect(row.lastElementChild).toBe(byId('ai-copy-answer'));
    expect(row).toContainElement(byId('ai-apply-insert'));
    fireEvent.click(byId('ai-copy-answer'));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('JOIN สองตาราง\nการวิเคราะห์: ดี\n\n- ใช้ EXPLAIN\n\nSELECT 1')
    );
    await waitFor(() => expect(byId('ai-copy-answer')).toHaveAttribute('title', 'Copied'));
  });
});

describe('AiAssistantPanel: Copy answer without SQL', () => {
  it('still has the copy icon, alone in its row on the right', async () => {
    await useProvider();
    vi.mocked(ai().ask).mockResolvedValueOnce({
      ok: true, providerName: 'Ollama (Local)', providerKind: 'local', model: 'llama3.2', isWriteOrDestructive: false,
      attachedTables: [], explanation: 'ใช้ index แล้ว',
    });
    await open();
    await send();
    const button = await screen.findByTestId('ai-copy-answer');
    expect(button.parentElement).toHaveClass('ai-card-actions');
    expect(button.parentElement!.children).toHaveLength(1);
  });
});

describe('estimateTokens', () => {
  it('counts about 4 characters per token for English and 2 for Thai', () => {
    expect(estimateTokens('SELECT 1')).toBe(2);
    expect(estimateTokens('ยอดขาย')).toBe(3);
  });
});

describe('AiAssistantPanel: Think switch', () => {
  it('turns thinking off and on for the provider in use, and tells the other panels', async () => {
    await useProvider();
    await open();
    const changed = vi.fn();
    window.addEventListener('unwalldb:ai-config-changed', changed);
    expect(byId('ai-think-toggle')).toHaveAttribute('aria-pressed', 'true');

    click('ai-think-toggle');
    await waitFor(() => expect(byId('ai-think-toggle')).toHaveAttribute('aria-pressed', 'false'));
    expect(ai().setProviderThinking).toHaveBeenCalledWith({ providerId: 'builtin-ollama', thinking: 'off' });
    expect(changed).toHaveBeenCalled();

    click('ai-think-toggle');
    await waitFor(() => expect(byId('ai-think-toggle')).toHaveAttribute('aria-pressed', 'true'));
    expect(ai().setProviderThinking).toHaveBeenLastCalledWith({ providerId: 'builtin-ollama', thinking: 'default' });
    window.removeEventListener('unwalldb:ai-config-changed', changed);
  });

  it('shows a refusal in the tooltip and stays as it was', async () => {
    await useProvider();
    vi.mocked(ai().setProviderThinking).mockResolvedValue({ ok: false, error: 'disk full' });
    await open();
    click('ai-think-toggle');
    await waitFor(() => expect(byId('ai-think-toggle')).toHaveAttribute('title', 'disk full'));
    expect(byId('ai-think-toggle')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('AiAssistantPanel: the add list', () => {
  const listed = () => screen.queryAllByRole('option', { name: /^Attach / });
  const attach = (name: string) => fireEvent.click(screen.getByRole('option', { name: `Attach ${name}` }));

  it('closes when focus leaves the attach bar from a chip', async () => {
    await useProvider();
    await open();
    const search = byId('ai-table-search');
    act(() => search.focus());
    attach('orders');
    expect(listed()).toHaveLength(1);
    act(() => screen.getByRole('button', { name: 'Remove orders' }).focus());
    act(() => byId('ai-prompt').focus());
    expect(listed()).toHaveLength(0);
  });

  it('keeps focus in the search after a keyboard attach, and stays closed at the limit', async () => {
    await useProvider();
    const tables = Array.from({ length: 12 }, (_, i) => `t${i}`);
    await open({ tables });
    const search = byId('ai-table-search');
    act(() => search.focus());
    act(() => screen.getByRole('option', { name: 'Attach t0' }).focus());
    attach('t0');
    expect(search).toHaveFocus();
    for (let i = 1; i < 10; i++) attach(`t${i}`);
    fireEvent.click(screen.getByRole('button', { name: 'Remove t0' }));
    expect(listed()).toHaveLength(0);
  });
});

describe('AiAssistantPanel: sending', () => {
  it('reads getConfig before each send and sends the request', async () => {
    await useProvider();
    await open();
    fireEvent.change(byId('ai-table-search'), { target: { value: 'ord' } });
    fireEvent.click(screen.getByRole('option', { name: 'Attach orders' }));

    vi.mocked(ai().getConfig).mockClear();
    await send('ยอดขาย');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(1));
    expect(ai().getConfig).toHaveBeenCalledTimes(1);
    expect(asked()).toMatchObject({
      mode: 'text-to-sql', prompt: 'ยอดขาย', sessionId: 's1', database: 'shop', settingsVersion: 1,
      selectedTables: ['orders'], currentSql: 'SELECT 1;\nSELECT * FROM orders;',
    });
    await screen.findByText('SELECT 1;');

    await useProvider(); // version 2
    vi.mocked(ai().getConfig).mockClear();
    await send('again');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(2));
    expect(ai().getConfig).toHaveBeenCalledTimes(1);
    expect(asked(1).settingsVersion).toBe(2);
    expect(asked(1).requestId).not.toBe(asked(0).requestId);
  });

  it('sends once on a double Ctrl+Enter', async () => {
    await useProvider();
    holdAsk();
    await open();
    type('q');
    fireEvent.keyDown(byId('ai-prompt'), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(byId('ai-prompt'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(ai().ask).toHaveBeenCalled());
    await act(async () => {});
    expect(ai().ask).toHaveBeenCalledTimes(1);
  });

  it('Stop cancels the request and ignores the late reply', async () => {
    await useProvider();
    const reply = holdAsk();
    await open();
    await send();
    await waitFor(() => expect(ai().ask).toHaveBeenCalled());
    click('ai-stop');
    expect(ai().cancelRequest).toHaveBeenCalledWith(asked().requestId);
    expect(byId('ai-card')).toHaveTextContent('Stopped');
    await reply({ ok: true, sql: 'SELECT late' });
    expect(screen.queryByText('SELECT late')).toBeNull();
    expect(byId('ai-send')).toBeInTheDocument();
  });

  it('New chat removes the conversation and stops the running request', async () => {
    await useProvider();
    await open();
    expect(byId('ai-new-chat')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'New chat' })).toBe(byId('ai-new-chat'));
    await send();
    await screen.findByText('SELECT 1;');
    const reply = holdAsk();
    await send('second');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(2));
    click('ai-new-chat');
    expect(ai().cancelRequest).toHaveBeenCalledWith(asked(1).requestId);
    expect(screen.queryByTestId('ai-card')).toBeNull();
    expect(byId('ai-new-chat')).toBeDisabled();
    await reply({ ok: true, sql: 'SELECT late' });
    expect(screen.queryByTestId('ai-card')).toBeNull();
    expect(byId('ai-send')).toBeInTheDocument();
  });

  it('shows "Stopped" for a cancelled reply, and errors as errors', async () => {
    await useProvider();
    vi.mocked(ai().ask).mockResolvedValueOnce({ ok: false, cancelled: true });
    vi.mocked(ai().ask).mockResolvedValueOnce({ ok: false, error: 'model not found' });
    vi.mocked(ai().ask).mockRejectedValueOnce(new Error('ipc broke'));
    await open();
    await send('a');
    await waitFor(() => expect(byId('ai-card')).toHaveTextContent('Stopped'));
    await send('b');
    expect(await screen.findByText('model not found')).toHaveClass('ai-error');
    await send('c');
    expect(await screen.findByText('ipc broke')).toHaveClass('ai-error');
  });

  it.each([
    ['hidden', { hidden: true }],
    ['another session', { sessionId: 's2' }],
  ])('cancels the running request: %s', async (_name, change) => {
    await useProvider();
    holdAsk();
    const { update } = await open();
    await send();
    await waitFor(() => expect(ai().ask).toHaveBeenCalled());
    update(change);
    expect(ai().cancelRequest).toHaveBeenCalledWith(asked().requestId);
  });

  it('cancels the running request on unmount', async () => {
    await useProvider();
    holdAsk();
    const { view } = await open();
    await send();
    await waitFor(() => expect(ai().ask).toHaveBeenCalled());
    view.unmount();
    expect(ai().cancelRequest).toHaveBeenCalledWith(asked().requestId);
  });
});

describe('AiAssistantPanel: external provider', () => {
  it('asks once per settings version; Cancel sends nothing', async () => {
    await useProvider('cloud');
    await open();
    // the shared mock's preview always names the built-in provider
    vi.mocked(ai().previewPayload).mockResolvedValueOnce({
      ok: true,
      preview: {
        providerName: 'Cloud', providerKind: 'external', model: 'llama3.2', effectivePolicy: 'selected-only',
        attachedTables: [], systemPrompt: '', historyMessages: [], userPrompt: '',
      },
    });

    await send();
    expect(await screen.findByTestId('ai-ack')).toHaveTextContent(
      'SQL queries and selected schema metadata will be sent to an external provider. Row data and credentials are never sent.',
    );
    expect(byId('ai-ack')).toHaveTextContent('Cloud');
    expect(byId('ai-ack')).toHaveTextContent('llama3.2');
    expect(byId('ai-ack')).toHaveTextContent('Selected tables only');
    click('ai-ack-cancel');
    await act(async () => {});
    expect(ai().ask).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ai-card')).toBeNull();
    expect(byId('ai-prompt')).toHaveValue('all orders');

    click('ai-send');
    await screen.findByTestId('ai-ack');
    click('ai-ack-continue');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(1));
    await screen.findByText('SELECT 1;');

    await send('same version');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('ai-ack')).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('ai-stop')).toBeNull());

    await ai().saveSettings({ timeoutSec: 60, schemaPolicy: 'sql-only' });
    await send('new version');
    expect(await screen.findByTestId('ai-ack')).toHaveTextContent('SQL only');
    expect(ai().ask).toHaveBeenCalledTimes(2);
  });

  it('shows the error and does not ask when the preview fails', async () => {
    await useProvider('cloud');
    vi.mocked(ai().previewPayload).mockResolvedValueOnce({ ok: false, error: 'no such session' });
    await open();
    await send();
    expect(await screen.findByText('no such session')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-ack')).toBeNull();
    expect(ai().ask).not.toHaveBeenCalled();
  });

  it.each([
    ['hidden', { hidden: true }],
    ['another session', { sessionId: 's2' }],
  ])('closes the question and never asks: %s', async (_name, change) => {
    await useProvider('cloud');
    const { update } = await open();
    await send();
    await screen.findByTestId('ai-ack');
    update(change);
    await act(async () => {});
    expect(screen.queryByTestId('ai-ack')).toBeNull();
    expect(ai().ask).not.toHaveBeenCalled();
    expect(byId('ai-card')).toHaveTextContent('Stopped');
  });

  it('Preview Payload shows the prompts without asking or acknowledging', async () => {
    await useProvider('cloud');
    await open();
    type('top customers');
    click('ai-preview');
    const dialog = await screen.findByTestId('ai-preview-dialog');
    expect(dialog).toHaveTextContent('You write SQL.');
    expect(dialog).toHaveTextContent('top customers');
    // 'You write SQL.' (14) + 'top customers' (13)
    expect(byId('ai-preview-size')).toHaveTextContent('27 characters · about 7 tokens');
    expect(dialog).toHaveTextContent('User prompt (13 characters)');
    expect(byId('ai-preview-total')).toHaveTextContent('In all: about 7 tokens (27 characters)');
    expect(vi.mocked(ai().previewPayload).mock.calls[0][0]).toMatchObject({ mode: 'text-to-sql', prompt: 'top customers', settingsVersion: 1 });
    expect(screen.queryByTestId('ai-ack')).toBeNull();
    expect(ai().ask).not.toHaveBeenCalled();
  });
});

describe('AiAssistantPanel: answers', () => {
  it('Insert at Cursor, Replace All and Copy never execute', async () => {
    await useProvider();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { props } = await open();
    await send();
    await screen.findByText('SELECT 1;');
    expect(screen.queryByTestId('ai-write-badge')).toBeNull();
    click('ai-apply-insert');
    expect(props.onApply).toHaveBeenLastCalledWith('insert-at-cursor', 'SELECT 1;');
    click('ai-apply-replace-all');
    expect(props.onApply).toHaveBeenLastCalledWith('replace-all', 'SELECT 1;');
    // A small icon in the SQL box, not a button among the actions
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(byId('ai-copy').closest('.ai-sql-box')).not.toBeNull();
    click('ai-copy');
    expect(writeText).toHaveBeenCalledWith('SELECT 1;');
    await waitFor(() => expect(byId('ai-copy')).toHaveAttribute('title', 'Copied'));
    expect(window.unwalldbApi.query.execute).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /run|execute/i })).toBeNull();
  });

  it('warns about write SQL', async () => {
    await useProvider();
    vi.mocked(ai().ask).mockResolvedValueOnce({ ok: true, sql: 'DELETE FROM orders', isWriteOrDestructive: true });
    await open();
    await send();
    expect(await screen.findByTestId('ai-write-badge')).toHaveTextContent('Write / destructive SQL — review before running');
  });

  it('Explain / Optimize sends the target statement and replaces exactly that text', async () => {
    await useProvider();
    const nodes = [{ operation: 'ALL', target: 'orders', isFullScan: true }];
    const getExplainNodes = vi.fn(() => nodes);
    vi.mocked(ai().ask).mockResolvedValueOnce({ ok: true, sql: 'SELECT id FROM orders', suggestions: ['Add an index'] });
    const { props } = await open({ getExplainNodes });
    click('ai-explain');
    await screen.findByText('Add an index');
    expect(getExplainNodes).toHaveBeenCalledWith('  SELECT * FROM orders  ');
    expect(asked()).toMatchObject({ mode: 'explain-optimize', sql: '  SELECT * FROM orders  ', explainNodes: nodes });
    click('ai-apply-replace');
    expect(props.onApply).toHaveBeenLastCalledWith('replace-target', 'SELECT id FROM orders', '  SELECT * FROM orders  ');
    click('ai-apply-below');
    expect(props.onApply).toHaveBeenLastCalledWith('insert-below', 'SELECT id FROM orders', '  SELECT * FROM orders  ');
  });

  it('says when there is no statement to explain', async () => {
    await useProvider();
    await open({ getTargetSql: () => '  ' });
    click('ai-explain');
    expect(await screen.findByText('No SQL statement to explain.')).toBeInTheDocument();
    expect(ai().ask).not.toHaveBeenCalled();
  });
});

describe('AiAssistantPanel: Fix with AI', () => {
  it('sends a fix request present on mount once, under StrictMode', async () => {
    await useProvider();
    const props = makeProps({ fixRequest: fix });
    render(<React.StrictMode><AiAssistantPanel {...props} /></React.StrictMode>);
    await screen.findByText('SELECT 1;');
    expect(ai().ask).toHaveBeenCalledTimes(1);
    expect(asked()).toMatchObject({ mode: 'fix-error', sql: 'SELEC 1', errorMessage: 'syntax error near SELEC' });
    expect(byId('ai-card')).toHaveTextContent('syntax error near SELEC');
    click('ai-apply-replace');
    expect(props.onApply).toHaveBeenLastCalledWith('replace-target', 'SELECT 1;', 'SELEC 1');
  });

  it('uses its own connection and leaves out tables attached elsewhere', async () => {
    await useProvider();
    const { update } = await open();
    fireEvent.change(byId('ai-table-search'), { target: { value: 'ord' } });
    fireEvent.click(screen.getByRole('option', { name: 'Attach orders' }));
    update({ fixRequest: { ...fix, sessionId: 's9', database: 'archive' } });
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(1));
    expect(asked()).toMatchObject({ sessionId: 's9', database: 'archive', selectedTables: [] });
  });

  it('stops the running request and starts the fix', async () => {
    await useProvider();
    holdAsk();
    const { update } = await open();
    await send();
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(1));
    update({ fixRequest: fix });
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(2));
    expect(ai().cancelRequest).toHaveBeenCalledWith(asked(0).requestId);
    expect(asked(1).mode).toBe('fix-error');
  });
});


describe('AiAssistantPanel: conversation', () => {
  const answer = (n: number): AiQueryResponse => ({ ok: true, sql: `SELECT ${n};`, explanation: `answer ${n}` });
  const turn = (n: number) => ({ mode: 'text-to-sql', prompt: `q${n}`, reply: { sql: `SELECT ${n};`, explanation: `answer ${n}` } });
  const calls = () => vi.mocked(ai().ask).mock.calls.map(([r]) => r);
  const compacts = () => calls().flatMap((r) => (r.mode === 'compact' ? [r] : []));
  const last = () => calls()[calls().length - 1];
  const settled = () => waitFor(() => expect(screen.queryByTestId('ai-stop')).toBeNull());

  /** Every normal request gets the next number; compact is answered by the given function */
  function numbered(compact: () => Promise<AiQueryResponse> = async () => ({ ok: true, explanation: 'AI summary' })) {
    let n = 0;
    vi.mocked(ai().ask).mockImplementation(async (r) => (r.mode === 'compact' ? compact() : answer(++n)));
  }

  async function ask(n: number) {
    await send(`q${n}`);
    await settled();
  }

  const turns = async (count: number) => {
    for (let n = 1; n <= count; n++) await ask(n);
  };

  async function start(compact?: () => Promise<AiQueryResponse>) {
    await useProvider();
    numbered(compact);
    return open();
  }

  it('sends the earlier turn with the second request, and none with the first', async () => {
    await start();
    await turns(2);
    expect(calls()[0]).not.toHaveProperty('history');
    expect(calls()[1].history).toEqual({ turns: [turn(1)] });
  });

  it('keeps the fields of each mode, never the plan', async () => {
    await useProvider();
    numbered();
    const { update } = await open({ getExplainNodes: () => [{ operation: 'scan', isFullScan: true }] });
    click('ai-explain');
    await settled();
    update({ fixRequest: fix });
    await waitFor(() => expect(calls()).toHaveLength(2));
    await settled();
    await ask(3);
    expect(last().history?.turns).toStrictEqual([
      { mode: 'explain-optimize', sql: '  SELECT * FROM orders  ', reply: expect.anything() },
      { mode: 'fix-error', sql: 'SELEC 1', errorMessage: 'syntax error near SELEC', reply: expect.anything() },
    ]);
  });

  it('sends neither failed nor stopped cards', async () => {
    await start();
    vi.mocked(ai().ask).mockResolvedValueOnce({ ok: false, error: 'nope' });
    await ask(1);
    holdAsk();
    await send('q2');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(2));
    click('ai-stop');
    numbered();
    await ask(3);
    expect(last()).not.toHaveProperty('history');
    await ask(4);
    expect(last().history).toEqual({ turns: [{ mode: 'text-to-sql', prompt: 'q3', reply: { sql: 'SELECT 1;', explanation: 'answer 1' } }] });
  });

  it('keeps 3 turns full and puts older ones in local lines until a batch is due', async () => {
    await start();
    await turns(6);
    expect(compacts()).toHaveLength(0);
    expect(last().history).toEqual({
      summary: '- q1 → SELECT 1;\n- q2 → SELECT 2;',
      turns: [turn(3), turn(4), turn(5)],
    });
  });

  it('compacts the oldest 3 at 6 unfolded turns, and again 3 sends later', async () => {
    await start();
    await turns(7);
    expect(compacts()).toHaveLength(1);
    expect(compacts()[0]).toMatchObject({ turns: [turn(1), turn(2), turn(3)], selectedTables: [], sessionId: 's1', database: 'shop' });
    expect(compacts()[0]).not.toHaveProperty('currentSql', expect.anything());
    expect(compacts()[0].previousSummary).toBeUndefined();
    expect(last().history).toEqual({ summary: 'AI summary', turns: [turn(4), turn(5), turn(6)] });
    expect(screen.getByText('Earlier turns summarized')).toHaveAttribute('title', 'AI summary\n- q4 → SELECT 4;');
    expect(screen.getAllByTestId('ai-card')).toHaveLength(7);

    await ask(8);
    await ask(9);
    expect(compacts()).toHaveLength(1);
    await ask(10);
    expect(compacts()[1]).toMatchObject({ previousSummary: 'AI summary', turns: [turn(4), turn(5), turn(6)] });
  });

  it.each([
    ['fails', { ok: false, error: 'nope' }],
    ['is cancelled', { ok: false, cancelled: true }],
    ['answers blank', { ok: true, explanation: '  ' }],
  ])('uses a local summary when compact %s', async (_name, reply) => {
    await start(async () => reply);
    await turns(7);
    expect(last().mode).toBe('text-to-sql');
    expect(last().history).toEqual({
      summary: '- q1 → SELECT 1;\n- q2 → SELECT 2;\n- q3 → SELECT 3;',
      turns: [turn(4), turn(5), turn(6)],
    });
  });

  it('masks passwords before cutting, and keeps the local summary within 1,500 characters', async () => {
    await useProvider();
    let n = 0;
    vi.mocked(ai().ask).mockImplementation(async (r) =>
      r.mode === 'compact' ? { ok: false } : { ok: true, sql: `SELECT ${++n} ${'x'.repeat(400)}` },
    );
    await open();
    // the 120-character cut falls inside the password
    await send(`CREATE ROLE ${'a'.repeat(86)} PASSWORD $$hunter2secret$$\nsecond line`);
    await settled();
    for (let i = 2; i <= 16; i++) await ask(i);
    const summary = last().history!.summary!;
    expect(summary.length).toBeLessThanOrEqual(1500);
    expect(summary).not.toContain('second line');

    const first = calls().find((r) => r.history?.summary)!.history!.summary!;
    expect(first).toContain('PASSWORD');
    expect(first).not.toContain('hunter2');
  });

  it('shows that it is summarizing, and Stop then sends nothing more', async () => {
    await start(() => new Promise<AiQueryResponse>(() => {}));
    await turns(6);
    await send('q7');
    await screen.findByText('Summarizing earlier turns…');
    click('ai-stop');
    await act(async () => {});
    expect(calls()).toHaveLength(7);
    expect(last().mode).toBe('compact');
    expect(ai().cancelRequest).toHaveBeenCalledWith(last().requestId);
    expect(screen.queryByText('Summarizing earlier turns…')).toBeNull();
  });

  it.each([
    ['New chat', () => click('ai-new-chat')],
    ['a database change', (update: (p: Partial<AiAssistantPanelProps>) => void) => update({ database: 'other' })],
    ['a session change', (update: (p: Partial<AiAssistantPanelProps>) => void) => update({ sessionId: 's2' })],
  ])('starts over after %s', async (_name, change) => {
    const { update } = await start();
    await turns(2);
    change(update);
    await ask(3);
    expect(last()).not.toHaveProperty('history');
    await ask(4);
    expect(last().history).toEqual({ turns: [turn(3)] });
  });

  it('does not take a late answer into the new conversation', async () => {
    const { update } = await start();
    const reply = holdAsk();
    await send('q1');
    await waitFor(() => expect(ai().ask).toHaveBeenCalledTimes(1));
    update({ database: 'other' });
    await reply(answer(1));
    numbered();
    await ask(2);
    expect(last()).not.toHaveProperty('history');
    await ask(3);
    expect(last().history).toEqual({ turns: [{ mode: 'text-to-sql', prompt: 'q2', reply: { sql: 'SELECT 1;', explanation: 'answer 1' } }] });
  });

  it('gives a fix for another database no history, and does not remember it here', async () => {
    const { update } = await start();
    await turns(1);
    update({ fixRequest: { ...fix, database: 'archive' } });
    await waitFor(() => expect(calls()).toHaveLength(2));
    await settled();
    expect(last()).not.toHaveProperty('history');
    await ask(3);
    expect(last().history).toEqual({ turns: [turn(1)] });
  });

  it('starts over, and says so, when the AI settings changed', async () => {
    await start();
    await turns(1);
    await useProvider('cloud');
    type('q2');
    click('ai-preview');
    await screen.findByTestId('ai-preview-dialog');
    expect(vi.mocked(ai().previewPayload).mock.calls[0][0]).not.toHaveProperty('history');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    vi.mocked(ai().previewPayload).mockClear();

    await send('q2');
    await screen.findByTestId('ai-ack');
    expect(vi.mocked(ai().previewPayload).mock.calls[0][0]).not.toHaveProperty('history');
    click('ai-ack-continue');
    await settled();
    expect(last()).not.toHaveProperty('history');
    expect(screen.getByText('AI settings changed: new conversation')).toBeInTheDocument();
  });

  it('asks about an external provider once for compact and request, about the request itself', async () => {
    await useProvider('cloud');
    numbered();
    await open();
    await send('q1');
    await screen.findByTestId('ai-ack');
    click('ai-ack-continue');
    await settled();
    for (let n = 2; n <= 6; n++) await ask(n);
    resetAiAck();
    vi.mocked(ai().previewPayload).mockClear();

    await send('q7');
    await screen.findByTestId('ai-ack');
    expect(compacts()).toHaveLength(0);
    expect(vi.mocked(ai().previewPayload).mock.calls[0][0]).toMatchObject({ mode: 'text-to-sql', prompt: 'q7' });
    click('ai-ack-continue');
    await settled();
    expect(compacts()).toHaveLength(1);
    expect(ai().previewPayload).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ai-ack')).toBeNull();
  });

  it('sends nothing, not even compact, when the acknowledgement is declined', async () => {
    await useProvider('cloud');
    numbered();
    await open();
    await send('q1');
    await screen.findByTestId('ai-ack');
    click('ai-ack-continue');
    await settled();
    for (let n = 2; n <= 6; n++) await ask(n);
    resetAiAck();
    await send('q7');
    await screen.findByTestId('ai-ack');
    click('ai-ack-cancel');
    await settled();
    expect(calls()).toHaveLength(6);
  });

  it('previews the history, and says when older turns will be summarized', async () => {
    await start();
    await turns(6);
    vi.mocked(ai().previewPayload).mockImplementation(async () => ({
      ok: true,
      preview: {
        providerName: 'P', providerKind: 'local', model: 'm', effectivePolicy: 'selected-only', attachedTables: [],
        systemPrompt: 'sys',
        historyMessages: [{ role: 'user', content: 'old question' }, { role: 'assistant', content: 'old reply' }],
        userPrompt: 'now',
      },
    }));
    type('q7');
    click('ai-preview');
    const dialog = await screen.findByTestId('ai-preview-dialog');
    expect(vi.mocked(ai().previewPayload).mock.calls[0][0].history?.turns).toEqual([turn(4), turn(5), turn(6)]);
    expect(dialog.textContent).toMatch(/sys.*old question.*old reply.*now/s);
    expect(dialog).toHaveTextContent('Older turns will be summarized when you send');
    expect(compacts()).toHaveLength(0);
  });
});
