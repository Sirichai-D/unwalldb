import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import { openList, press, settle, suggestions, type as typeSql } from '../helpers/sql-editor';

const tab: WorkspaceTab = {
  id: 'tab-q-ac',
  title: 'Query 1',
  type: 'query',
  connectionId: 'sess-1',
  database: 'db_a',
  environment: 'dev',
  isDirty: false,
};

const tables = (...names: string[]) => names.map((name) => ({ name, kind: 'table' as const }));
const countLabel = () => screen.getByTestId('sql-autocomplete-trigger-btn');

describe('SQLEditorPane autocomplete after a database change or a query run', () => {
  afterEach(() => vi.restoreAllMocks());

  // listObjects stays pending until the test resolves it, per database
  const deferListObjects = () => {
    const pending: Record<string, (objs: any[]) => void> = {};
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockImplementation(
      (_sessionId, database) => new Promise((resolve) => (pending[database] = resolve))
    );
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['db_a', 'db_b']);
    return pending;
  };

  const chooseDatabase = async (name: string) => {
    const option = await screen.findByRole('option', { name });
    fireEvent.change(option.closest('select')!, { target: { value: name } });
  };

  it('drops the old table list while the new database loads, then shows the new one', async () => {
    const pending = deferListObjects();
    render(<SQLEditorPane tab={tab} initialSql="" />);
    await act(async () => pending.db_a(tables('a1', 'a2')));
    expect(countLabel()).toHaveTextContent('2 tables');
    act(() => void press({ code: 'Space', ctrlKey: true }, screen.getByTestId('sql-code-editor')));
    await openList();

    await chooseDatabase('db_b');
    expect(countLabel()).toHaveTextContent('0 tables');
    expect(suggestions()).toEqual([]);

    await act(async () => pending.db_b(tables('b1', 'b2', 'b3')));
    expect(countLabel()).toHaveTextContent('3 tables');
  });

  it('ignores a late response from the previous database', async () => {
    const pending = deferListObjects();
    render(<SQLEditorPane tab={tab} initialSql="" />);
    await waitFor(() => expect(pending.db_a).toBeDefined());

    await chooseDatabase('db_b');
    await act(async () => pending.db_b(tables('b1')));
    await act(async () => pending.db_a(tables('a1', 'a2')));
    expect(countLabel()).toHaveTextContent('1 tables');
  });

  it.each([
    ['Ctrl+Enter', () => press({ key: 'Enter', ctrlKey: true }, screen.getByTestId('sql-code-editor'))],
    ['the Run button', () => fireEvent.click(screen.getByTitle('Run Statement / Selection (Ctrl+Enter)'))],
  ])('closes the Suggestions box when a query runs via %s', async (_name, run) => {
    const execute = vi.spyOn(window.unwalldbApi.query, 'execute');
    render(<SQLEditorPane tab={tab} initialSql="" />);
    typeSql('SELECT COU', screen.getByTestId('sql-code-editor'));
    await openList();

    await act(async () => {
      run();
    });
    expect(execute).toHaveBeenCalled();
    await settle();
    expect(suggestions()).toEqual([]);
  });
});
