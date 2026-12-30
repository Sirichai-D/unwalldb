/** E2: typing in one query tab must not redraw the others, and the tab must still know its text. */
import React, { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { WorkspaceProvider, TabStatusScope, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { SQLEditorPane } from '../../src/renderer/components/query';
import { type as typeSql } from '../helpers/sql-editor';

const commits: Record<string, number> = {};
let workspace: ReturnType<typeof useWorkspace>;

/** The query tabs, mounted the way App does it */
const Tabs = ({ hidden }: { hidden?: string }) => {
  workspace = useWorkspace();
  return (
    <>
      {workspace.tabs.filter((t) => t.id !== hidden).map((t) => (
        <Profiler
          key={t.id}
          id={t.id}
          onRender={(id) => {
            commits[id] = (commits[id] ?? 0) + 1;
          }}
        >
          <div data-testid={t.id}>
            <TabStatusScope tabId={t.id}>
              <SQLEditorPane tab={t} initialSql={t.data?.sql as string} />
            </TabStatusScope>
          </div>
        </Profiler>
      ))}
    </>
  );
};

const tabs = ['a', 'b', 'c'].map((id) => ({
  id, title: id, type: 'query' as const, environment: 'dev' as const, isDirty: false,
  data: { sql: 'SELECT 1', savedSql: 'SELECT 1', sessionId: 's1' },
}));
const view = (hidden?: string) => (
  <WorkspaceProvider initialTabs={tabs}>
    <Tabs hidden={hidden} />
  </WorkspaceProvider>
);

const tabA = () => workspace.tabs.find((t) => t.id === 'a')!;
const inA = <T extends Element>(css: string) => screen.getByTestId('a').querySelector(css) as unknown as T;
const type = (value: string) =>
  act(async () => typeSql(value, inA('.sql-editor-pane')));
const wait = () => act(async () => void vi.advanceTimersByTime(1000));
const click = (el: Element) => act(async () => void fireEvent.click(el));

let save: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['one', 'two']);
  save = vi.spyOn(window.unwalldbApi.query, 'saveSqlFile').mockResolvedValue({ success: true, filePath: 'C:/q.sql' } as any);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('E2 typing in the SQL editor', () => {
  it('does not redraw the other tabs while typing in a dirty tab', async () => {
    await act(async () => void render(view()));
    await type('SELECT 2');
    for (const k of Object.keys(commits)) delete commits[k];
    await type('SELECT 23');
    await type('SELECT 234');
    expect([commits.b ?? 0, commits.c ?? 0]).toEqual([0, 0]);
    await wait();
    expect(tabA().data?.sql).toBe('SELECT 234');
  });

  // The rest hold before the change too: they guard what a delayed write could break
  it('marks the tab dirty, and clean again, at once', async () => {
    await act(async () => void render(view()));
    await type('SELECT 2');
    expect(tabA().isDirty).toBe(true);
    await type('SELECT 1');
    expect(tabA().isDirty).toBe(false);
  });

  it('saves the latest text when closing right after a key', async () => {
    await act(async () => void render(view()));
    await type('SELECT 2');
    await type('SELECT 23');
    await act(async () => void workspace.requestCloseTab('a'));
    await click(screen.getByTestId('unsaved-save-btn'));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ content: 'SELECT 23' }));
    await wait();
    expect(tabA()).toBeUndefined();
  });

  it('keeps the text when the editor is unmounted before the delay', async () => {
    let rerender!: (ui: React.ReactElement) => void;
    await act(async () => void ({ rerender } = render(view())));
    await type('SELECT 2');
    await type('SELECT 23');
    await act(async () => void rerender(view('a')));
    expect(tabA().data?.sql).toBe('SELECT 23');
  });

  it('does not undo a save or a database change made during the delay', async () => {
    await act(async () => void render(view()));
    await type('SELECT 2');
    await type('SELECT 23');
    await click(inA('[data-testid="sql-save-file-btn"]'));
    await act(async () =>
      void fireEvent.change(inA('[data-testid="sql-database-select"]'), { target: { value: 'two' } })
    );
    await wait();
    expect(tabA()).toMatchObject({ isDirty: false, database: 'two' });
    expect(tabA().data).toMatchObject({ sql: 'SELECT 23', savedSql: 'SELECT 23', filePath: 'C:/q.sql', database: 'two' });
  });
});
