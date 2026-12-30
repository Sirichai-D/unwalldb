/** Welcome page: the Start actions and the Ctrl+K button of the footer */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { getValue, type } from '../helpers/sql-editor';

beforeAll(() => {
  for (const prop of ['clientHeight', 'offsetHeight']) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
  }
});

let save: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([]);
  save = vi
    .spyOn(window.unwalldbApi.query, 'saveSqlFile')
    .mockImplementation(async (p: any) => ({ success: true, filePath: p.filePath || 'D:\\q\\new.sql' }));
});
afterEach(() => vi.restoreAllMocks());

const start = () => act(async () => void render(<ThemeProvider><App /></ThemeProvider>));
const click = (testId: string) => act(async () => void fireEvent.click(screen.getByTestId(testId)));
const tabs = () => screen.queryAllByTestId(/^tab-item-/);
const message = () => screen.getByTestId('status-message').textContent;
const open = async (result: any) => {
  vi.spyOn(window.unwalldbApi.query, 'openSqlFile').mockImplementation(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  await start();
  await click('welcome-open-sql-btn');
};
const openText = (content: string, filePath = 'D:\\q\\report.sql') => open({ success: true, filePath, content });
const editorText = () => getValue(screen.getByTestId('sql-code-editor'));
const pressSave = () => act(async () => void fireEvent.click(screen.getByTestId('sql-save-file-btn')));

it('New SQL Query opens a SQL tab', async () => {
  await start();
  await click('welcome-new-query-btn');
  expect(tabs()).toHaveLength(1);
  expect(tabs()[0]).toHaveTextContent('New Query');
  expect(screen.getByTestId('sql-editor-pane')).toBeInTheDocument();
});

describe('Open SQL File', () => {
  it('opens a clean tab named after the file, and Save writes back to it with its CRLF', async () => {
    await openText('SELECT 1;\r\nSELECT 2;');
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveTextContent('report.sql');
    expect(screen.queryByTestId(/^tab-dirty-/)).not.toBeInTheDocument();
    expect(editorText()).toContain('SELECT 1;');
    expect(message()).toContain('Opened D:\\q\\report.sql');
    await pressSave();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'D:\\q\\report.sql', content: 'SELECT 1;\r\nSELECT 2;' })
    );
  });

  it('opens an empty file', async () => {
    await openText('');
    expect(tabs()[0]).toHaveTextContent('report.sql');
    expect(editorText()).toBe('');
    // Save is off while there is no text
    await act(async () => type('SELECT 3;', screen.getByTestId('sql-code-editor')));
    await pressSave();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ filePath: 'D:\\q\\report.sql', content: 'SELECT 3;' }));
  });

  it('does not bind a file that is not UTF-8: Save asks, and suggests its name once', async () => {
    await openText('SELECT "\uFFFD";', 'D:\\q\\legacy.sql');
    expect(tabs()[0]).toHaveTextContent('legacy.sql');
    expect(message()).toContain('not UTF-8');
    await pressSave();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: undefined, defaultFileName: 'legacy.sql' })
    );
  });

  it('opens nothing on Cancel', async () => {
    await open({ success: false, cancelled: true });
    expect(window.unwalldbApi.query.openSqlFile).toHaveBeenCalledTimes(1);
    expect(tabs()).toHaveLength(0);
    expect(message()).not.toContain('failed');
  });

  it.each([
    ['reported', { success: false, error: 'EACCES' }],
    ['thrown', new Error('EACCES')],
  ])('says in the status bar why it failed (%s)', async (_, result) => {
    await open(result);
    expect(tabs()).toHaveLength(0);
    expect(message()).toContain('Open file failed: EACCES');
  });

  it('exports a result under the name of the file, without .sql', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
      { id: 'a', name: 'Files', dialect: 'sqlite', filePath: 'a.db', database: 'main' },
    ] as any);
    vi.spyOn(window.unwalldbApi.connection, 'connect').mockResolvedValue({
      sessionId: 's1',
      serverInfo: { dialect: 'sqlite' },
    } as any);
    vi.spyOn(window.unwalldbApi.query, 'openSqlFile').mockResolvedValue({
      success: true,
      filePath: 'D:\\q\\report.sql',
      content: 'SELECT 1;',
    });
    vi.spyOn(window.unwalldbApi.query, 'execute').mockResolvedValue({
      queryId: 'q',
      success: true,
      totalExecutionTimeMs: 1,
      results: [{ statementIndex: 0, sql: 'SELECT 1;', rows: [{ n: 1 }], columns: [{ name: 'n', type: 'int' }], executionTimeMs: 1 }],
    } as any);
    const exportResult = vi.spyOn(window.unwalldbApi.export, 'exportResult');
    await start();
    await act(async () => void fireEvent.doubleClick(screen.getByTestId('sidebar-conn-a')));
    await click('welcome-open-sql-btn');
    await click('sql-run-btn');
    await click('export-btn');
    expect(exportResult).toHaveBeenCalledWith(expect.objectContaining({ tableName: 'report' }));
  });
});

it('Quick SQLite is a button with an explanation while there are no connections', async () => {
  await start();
  expect(screen.getByTestId('welcome-quick-sqlite-btn')).toHaveTextContent(/A temporary database/);
  expect(screen.getByTestId('welcome-quick-sqlite-btn')).not.toHaveClass('welcome-link');
});

it('Quick SQLite is a small link once there are connections', async () => {
  vi.spyOn(window.unwalldbApi.connection, 'listProfiles').mockResolvedValue([
    { id: 'a', name: 'Files', dialect: 'sqlite', filePath: 'a.db' },
  ] as any);
  await start();
  expect(screen.getByTestId('welcome-quick-sqlite-btn')).toHaveTextContent(/^Try temporary SQLite demo$/);
  expect(screen.getByTestId('welcome-quick-sqlite-btn')).toHaveClass('welcome-link');
});

it('the Ctrl+K button of the footer opens the Command Palette', async () => {
  await start();
  expect(screen.queryByTestId('command-palette-input')).not.toBeInTheDocument();
  await click('welcome-command-palette-btn');
  expect(screen.getByTestId('command-palette-input')).toBeInTheDocument();
});
