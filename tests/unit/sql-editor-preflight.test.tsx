// The query tab's side of the pre-flight check: when it opens before Run, the Pre-flight button,
// Insert Backup Above and Proceed. The window itself is tested in ai-preflight-modal.test.tsx.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import { getValue, select, sqlEditor } from '../helpers/sql-editor';

const tab = (environment: 'dev' | 'prod'): WorkspaceTab => ({
  id: `tab-pf-${environment}`,
  title: 'Query 1',
  type: 'query',
  connectionId: 'sess-1',
  connectionName: 'Local',
  database: 'main',
  environment,
  isDirty: false,
});

const api = () => window.unwalldbApi;
const userRuns = () => vi.mocked(api().query.execute).mock.calls.map((c) => c[0]).filter((o) => !/sqlite_master/.test(o.sql));
const flushFrame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));

async function open(sql: string, environment: 'dev' | 'prod' = 'dev') {
  const view = render(<SQLEditorPane tab={tab(environment)} initialSql={sql} />);
  await act(async () => {});
  return view;
}
const run = () => act(async () => fireEvent.click(screen.getByTestId('sql-run-btn')));

describe('SQLEditorPane: pre-flight check', () => {
  beforeEach(() => window.localStorage.clear());

  it('asks before DROP on dev with AI off, without Deep Review, and Cancel runs nothing', async () => {
    await open('DROP TABLE t;');
    await run();
    expect(screen.getByTestId('safety-guardrail-modal')).toHaveTextContent('HIGH RISK');
    expect(screen.queryByTestId('preflight-deep-review')).toBeNull();
    fireEvent.click(screen.getByTestId('guardrail-cancel-btn'));
    expect(screen.queryByTestId('safety-guardrail-modal')).toBeNull();
    expect(userRuns()).toHaveLength(0);
  });

  it('runs an UPDATE with a WHERE on dev straight away', async () => {
    await open('UPDATE t SET a = 1 WHERE id = 2;');
    await run();
    expect(screen.queryByTestId('safety-guardrail-modal')).toBeNull();
    expect(userRuns()).toHaveLength(1);
  });

  it('Proceed runs the checked SQL once, confirmed', async () => {
    await open('DELETE FROM t;');
    await run();
    await act(async () => fireEvent.click(screen.getByTestId('guardrail-confirm-btn')));
    expect(userRuns()).toEqual([expect.objectContaining({ sql: 'DELETE FROM t;', confirmedDangerous: true })]);
  });

  it('Insert Backup Above puts the script first, selected, and runs nothing', async () => {
    await open('DELETE FROM t;');
    await run();
    fireEvent.click(screen.getByTestId('preflight-insert-backup'));
    await flushFrame();
    const text = getValue();
    expect(text).toMatch(/^CREATE TABLE \S*t_bak_\d{8}_\d{6}\S* AS SELECT \* FROM t;\n\nDELETE FROM t;$/);
    const { from, to } = sqlEditor().state.selection.main;
    expect(text.slice(from, to)).toBe(text.split('\n\n')[0]);
    expect(screen.queryByTestId('safety-guardrail-modal')).toBeNull();
    expect(userRuns()).toHaveLength(0);
  });

  it('the Pre-flight button checks the statement at the cursor and says when nothing is risky', async () => {
    await open('SELECT 1;\nUPDATE t SET a = 1 WHERE id = 2;');
    select(0);
    fireEvent.click(screen.getByTestId('sql-preflight-btn'));
    expect(screen.getByTestId('safety-guardrail-modal')).toHaveTextContent('No risky statements found.');
    expect(screen.queryByTestId('guardrail-confirm-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('guardrail-cancel-btn'));

    // a WHERE does not ask before Run on dev, but the button shows it with its backup
    select(15);
    fireEvent.click(screen.getByTestId('sql-preflight-btn'));
    expect(screen.getByTestId('safety-guardrail-modal')).toHaveTextContent('LOW RISK');
    expect((screen.getByLabelText('Backup script') as HTMLTextAreaElement).value).toContain('WHERE id = 2');
    expect(userRuns()).toHaveLength(0);
  });

  it('asks before ALTER on dev only for a table listObjects estimates at 50,000 rows or more', async () => {
    vi.mocked(api().table!.listObjects!).mockResolvedValue([
      { name: 'big', kind: 'table', estimatedRows: 60_000 },
      { name: 'small', kind: 'table', estimatedRows: 10 },
    ]);
    const first = await open('ALTER TABLE small ADD c INT;');
    await waitFor(() => expect(api().table!.listObjects).toHaveBeenCalled());
    await run();
    expect(screen.queryByTestId('safety-guardrail-modal')).toBeNull();
    first.unmount();

    await open('ALTER TABLE big ADD c INT;');
    await run();
    expect(screen.getByTestId('safety-guardrail-modal')).toHaveTextContent('HIGH RISK');
  });

  it('offers Deep Review while AI is on and a provider is set up', async () => {
    window.localStorage.setItem('unwalldb:ai-enabled', '1');
    await api().ai.setActive({ providerId: 'builtin-ollama', model: 'llama3.2' });
    await open('DROP TABLE t;');
    await run();
    expect(await screen.findByTestId('preflight-deep-review')).toBeInTheDocument();
  });
});
