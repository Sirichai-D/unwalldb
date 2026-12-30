import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AiPreflightModal, type AiPreflightModalProps } from '../../src/renderer/components/ai/AiPreflightModal';
import { resetAiAck } from '../../src/renderer/components/ai/ai-ack-state';
import type { PreflightResult } from '../../src/renderer/components/query/preflight-check';
import type { AiQueryResponse } from '../../src/shared/types/ai';

const URL_CLOUD = 'https://api.example.com/v1/chat/completions';
const ai = () => window.unwalldbApi.ai;
const byId = (id: string) => screen.getByTestId(id);
const query = (id: string) => screen.queryByTestId(id);

const result: PreflightResult = {
  findings: [
    {
      statement: 'DELETE FROM orders',
      kind: 'delete',
      tables: ['orders'],
      hasWhere: false,
      estimatedRows: 120000,
      risk: 'high',
      prompts: true,
      warnings: ['DELETE without WHERE changes every row.'],
      backupSql: 'CREATE TABLE orders_bak AS SELECT * FROM orders;',
    },
    {
      statement: 'DROP TABLE logs',
      kind: 'drop-table',
      tables: ['logs'],
      hasWhere: false,
      risk: 'high',
      prompts: true,
      warnings: ['DROP removes the table.'],
    },
  ],
  riskLevel: 'high',
  shouldPrompt: true,
  backupSql: 'CREATE TABLE orders_bak AS SELECT * FROM orders;',
  lockAdvice: 'The table may be locked for a long time.',
};

const clean: PreflightResult = { findings: [], riskLevel: null, shouldPrompt: false, backupSql: '' };

const aiTarget = { sessionId: 's1', database: 'shop', selectedTables: Array.from({ length: 12 }, (_, i) => `t${i}`) };

async function useProvider(active: 'ollama' | 'cloud' = 'ollama') {
  if (active === 'cloud') await ai().saveProvider({ name: 'Cloud', kind: 'external', chatUrl: URL_CLOUD });
  await ai().setActive({ providerId: active === 'cloud' ? 'ai-2' : 'builtin-ollama', model: 'llama3.2' });
}

async function open(over: Partial<AiPreflightModalProps> = {}) {
  const props: AiPreflightModalProps = {
    result,
    environment: 'prod',
    ai: aiTarget,
    manual: false,
    onCancel: vi.fn(),
    onInsertBackup: vi.fn(),
    onProceed: vi.fn(),
    ...over,
  };
  const view = render(<AiPreflightModal {...props} />);
  await act(async () => {});
  return { props, view };
}

/** Focuses first, as a real click does */
async function press(id: string) {
  await act(async () => {
    byId(id).focus();
    fireEvent.click(byId(id));
  });
}

async function escape() {
  await act(async () => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' }));
}

/** ask() that answers only when the test says so */
function holdAsk() {
  let resolve!: (r: AiQueryResponse) => void;
  vi.mocked(ai().ask).mockImplementation(() => new Promise<AiQueryResponse>((r) => (resolve = r)));
  return (r: AiQueryResponse) => act(async () => resolve(r));
}

beforeEach(() => resetAiAck());

describe('AiPreflightModal: local check', () => {
  it('shows the findings and the backup without AI', async () => {
    await useProvider();
    await open({ ai: null });
    const modal = byId('safety-guardrail-modal');
    for (const text of [
      'HIGH RISK',
      'PROD',
      'DELETE FROM orders',
      'DELETE without WHERE changes every row.',
      'The table may be locked for a long time.',
      'Run the backup on its own first',
    ]) {
      expect(modal).toHaveTextContent(text);
    }
    // the row count is one of the analyzer's warnings, not a line of the modal's own
    expect(modal).not.toHaveTextContent('Rows (estimate):');
    expect(screen.getByRole('textbox', { name: 'Backup script' })).toHaveValue(result.backupSql);
    expect(query('preflight-deep-review')).toBeNull();
    expect(ai().getConfig).not.toHaveBeenCalled();
  });

  it('gives Cancel the initial focus and calls onCancel', async () => {
    const { props } = await open({ ai: null });
    expect(document.activeElement).toBe(byId('guardrail-cancel-btn'));
    await press('guardrail-cancel-btn');
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it('inserts the edited backup script, and disables Insert when it is emptied', async () => {
    const { props } = await open({ ai: null });
    const box = screen.getByRole('textbox', { name: 'Backup script' });
    fireEvent.change(box, { target: { value: 'CREATE TABLE b2 AS SELECT 1;' } });
    await press('preflight-insert-backup');
    expect(props.onInsertBackup).toHaveBeenCalledWith('CREATE TABLE b2 AS SELECT 1;');
    expect(props.onProceed).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '  ' } });
    expect(byId('preflight-insert-backup')).toBeDisabled();
  });

  it('proceeds', async () => {
    const { props } = await open({ ai: null });
    await press('guardrail-confirm-btn');
    expect(props.onProceed).toHaveBeenCalledTimes(1);
  });

  it('has no backup block without a backup script', async () => {
    await open({ ai: null, result: { ...result, backupSql: '' } });
    byId('safety-guardrail-modal');
    expect(query('preflight-insert-backup')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('offers only Close when a manual check finds nothing', async () => {
    await useProvider();
    const { props } = await open({ result: clean, manual: true });
    expect(byId('safety-guardrail-modal')).toHaveTextContent('No risky statements found.');
    expect(query('guardrail-confirm-btn')).toBeNull();
    expect(query('preflight-insert-backup')).toBeNull();
    expect(query('preflight-deep-review')).toBeNull();
    expect(byId('guardrail-cancel-btn')).toHaveTextContent('Close');
    expect(document.activeElement).toBe(byId('guardrail-cancel-btn'));
    await press('guardrail-cancel-btn');
    expect(props.onCancel).toHaveBeenCalled();
  });
});

describe('AiPreflightModal: Deep Review', () => {
  it('is hidden with no provider', async () => {
    await open();
    byId('safety-guardrail-modal');
    expect(query('preflight-deep-review')).toBeNull();
  });

  it('is hidden when the config cannot be read', async () => {
    vi.mocked(ai().getConfig).mockRejectedValueOnce(new Error('boom'));
    await open();
    byId('safety-guardrail-modal');
    expect(query('preflight-deep-review')).toBeNull();
  });

  it('keeps the section and shows the error when the provider was removed meanwhile', async () => {
    await useProvider();
    await open();
    const now = await ai().getConfig();
    vi.mocked(ai().getConfig).mockResolvedValueOnce({ ...now, settings: { ...now.settings, model: '' } });
    await press('preflight-deep-review');
    const modal = byId('safety-guardrail-modal');
    expect(modal).toHaveTextContent('Set up an AI provider and model first.');
    expect(modal).toContainElement(document.activeElement as HTMLElement);
    expect(ai().ask).not.toHaveBeenCalled();
  });

  it('sends one preflight-review request and shows the answer', async () => {
    await useProvider();
    vi.mocked(ai().ask).mockResolvedValue({
      ok: true,
      sql: 'INSERT INTO orders SELECT * FROM orders_bak;',
      explanation: 'Every order goes away.',
      suggestions: ['Check the foreign keys.'],
    });
    await open();
    await press('preflight-deep-review');

    const sql = 'DELETE FROM orders;\nDROP TABLE logs';
    expect(ai().ask).toHaveBeenCalledTimes(1);
    expect(ai().ask).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'preflight-review',
        sql,
        currentSql: sql,
        sessionId: 's1',
        database: 'shop',
        selectedTables: aiTarget.selectedTables.slice(0, 10),
      }),
    );
    const modal = byId('safety-guardrail-modal');
    expect(modal).toHaveTextContent('Every order goes away.');
    expect(modal).toHaveTextContent('Check the foreign keys.');
    expect(modal).toHaveTextContent('INSERT INTO orders SELECT * FROM orders_bak;');
  });

  it('shows a failure and still lets the user proceed', async () => {
    await useProvider();
    vi.mocked(ai().ask).mockResolvedValue({ ok: false, error: 'The model timed out.' });
    const { props } = await open();
    await press('preflight-deep-review');
    expect(byId('safety-guardrail-modal')).toHaveTextContent('The model timed out.');
    await press('guardrail-confirm-btn');
    expect(props.onProceed).toHaveBeenCalled();
  });

  it('stops a running request once', async () => {
    await useProvider();
    holdAsk();
    const { view } = await open();
    await press('preflight-deep-review');
    await press('preflight-stop');
    expect(byId('safety-guardrail-modal')).toHaveTextContent('Stopped');
    view.unmount();
    expect(ai().cancelRequest).toHaveBeenCalledTimes(1);
  });

  it.each(['guardrail-cancel-btn', 'guardrail-confirm-btn', 'preflight-insert-backup'])(
    '%s cancels the running request once',
    async (id) => {
      await useProvider();
      holdAsk();
      const { view } = await open();
      await press('preflight-deep-review');
      await press(id);
      view.unmount();
      expect(ai().cancelRequest).toHaveBeenCalledTimes(1);
    },
  );

  it('cancels the running request on unmount', async () => {
    await useProvider();
    const answer = holdAsk();
    const { view } = await open();
    await press('preflight-deep-review');
    const { requestId } = vi.mocked(ai().ask).mock.calls[0][0];
    view.unmount();
    expect(ai().cancelRequest).toHaveBeenCalledWith(requestId);
    await answer({ ok: true });
  });

  it('asks before sending to an external provider, and sends nothing when declined', async () => {
    await useProvider('cloud');
    await open();
    await press('preflight-deep-review');
    expect(byId('ai-ack')).toBeInTheDocument();
    await press('ai-ack-cancel');
    expect(query('ai-ack')).toBeNull();
    expect(ai().ask).not.toHaveBeenCalled();
    expect(byId('preflight-deep-review')).toBeInTheDocument();
  });

  it('sends after the external provider is acknowledged', async () => {
    await useProvider('cloud');
    await open();
    await press('preflight-deep-review');
    await press('ai-ack-continue');
    expect(ai().ask).toHaveBeenCalledTimes(1);
  });

  it('closes only the acknowledgement on Escape', async () => {
    await useProvider('cloud');
    const { props } = await open();
    await press('preflight-deep-review');
    await escape();
    expect(query('ai-ack')).toBeNull();
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(byId('safety-guardrail-modal')).toContainElement(document.activeElement as HTMLElement);
    await escape();
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });
});
