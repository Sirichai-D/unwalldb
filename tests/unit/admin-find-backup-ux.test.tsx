// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { AdminDiagnosticsModal } from '../../src/renderer/components/phase6/AdminDiagnosticsModal';

const api = () => (window as any).unwalldbApi;

function open(initialTab: 'find' | 'backup') {
  return render(
    <AdminDiagnosticsModal
      isOpen
      sessionId="sess-1"
      database="shop"
      dialect="sqlite"
      initialTab={initialTab}
      onClose={() => {}}
    />
  );
}

const rows = [
  {
    id: 1,
    name: 'Alice alice',
    note: null,
    meta: { a: 1 },
    list: [1, 2, 3],
    blob: new Uint8Array([9, 8, 7]),
  },
  { id: 2, name: 'a.b axb', buf: { '0': 1, '1': 2 }, empty: {}, at: new Date('2020-01-02T03:04:05Z') },
];

function mockFind() {
  const fn = vi.fn(async () => ({
    success: true,
    query: 'x',
    totalMatches: 2,
    executionTimeMs: 1,
    tableMatches: [{ tableName: 'users', matchedColumns: ['name'], matchCount: 2, sampleRows: rows }],
  }));
  api().phase6.findInDatabase = fn;
  return fn;
}

const input = () => screen.getByTestId('input-find-in-db');
const results = () => screen.getByTestId('find-results-container');
const marks = () => Array.from(results().querySelectorAll('mark')).map((m) => m.textContent);
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const pressEnter = () =>
  act(async () => {
    fireEvent.keyDown(input(), { key: 'Enter' });
  });

describe('Find in Database UX', () => {
  it('runs the search on Enter, but not when empty or already running', async () => {
    let finish!: (value: unknown) => void;
    const fn = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    api().phase6.findInDatabase = fn;
    open('find');

    await pressEnter();
    expect(fn).not.toHaveBeenCalled();

    type('alice');
    await pressEnter();
    await pressEnter();
    expect(fn).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ success: true, query: 'alice', totalMatches: 0, tableMatches: [], executionTimeMs: 1 });
    });
  });

  it('shows sample rows as a table with formatted cells', async () => {
    mockFind();
    open('find');
    type('zzz');
    await pressEnter();

    const headers = within(results()).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['id', 'name', 'note', 'meta', 'list', 'blob', 'buf', 'empty', 'at']);

    const [first, second] = within(results())
      .getAllByRole('row')
      .slice(1)
      .map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent));
    expect(first).toEqual(['1', 'Alice alice', 'NULL', '{"a":1}', '[1,2,3]', '(binary, 3 bytes)', 'NULL', 'NULL', 'NULL']);
    expect(second).toEqual(['2', 'a.b axb', 'NULL', 'NULL', 'NULL', 'NULL', '(binary, 2 bytes)', '{}', '2020-01-02T03:04:05.000Z']);
    expect(within(results()).getByTitle('Alice alice')).toBeInTheDocument();
  });

  it('highlights matches according to the options used for that search', async () => {
    mockFind();
    open('find');

    type('alice');
    await pressEnter();
    expect(marks()).toEqual(['Alice', 'alice']);

    // editing the box afterwards must not re-mark old results
    type('axb');
    expect(marks()).toEqual(['Alice', 'alice']);

    fireEvent.click(screen.getByTestId('checkbox-find-case'));
    type('alice');
    await pressEnter();
    expect(marks()).toEqual(['alice']);

    type('a.b');
    await pressEnter();
    expect(marks()).toEqual(['a.b']);

    fireEvent.click(screen.getByTestId('checkbox-find-regex'));
    await pressEnter();
    expect(marks()).toEqual([]);
  });
});

describe('Backup & Restore UX', () => {
  let confirm: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  });
  afterEach(() => confirm.mockRestore());

  const restoreButton = () => screen.getByTestId('btn-restore-backup');
  const restorePath = () => screen.getByTestId('input-restore-filepath') as HTMLInputElement;
  const click = (el: HTMLElement) =>
    act(async () => {
      fireEvent.click(el);
    });

  it('keeps the two file paths separate and enables Restore only with its own path', async () => {
    api().dialog.pickOpenFile = vi.fn(async () => ({ canceled: false, filePath: 'C:/r.dbbak' }));
    open('backup');
    const backupPath = screen.getByTestId('input-backup-filepath') as HTMLInputElement;

    fireEvent.change(backupPath, { target: { value: 'C:/b.dbbak' } });
    expect(restoreButton()).toBeDisabled();

    await click(within(screen.getByTestId('box-restore')).getByTestId('btn-pick-restore-file'));
    expect(restorePath().value).toBe('C:/r.dbbak');
    expect(backupPath.value).toBe('C:/b.dbbak');
    expect(restoreButton()).toBeEnabled();
    expect(restoreButton()).toHaveClass('p6-btn-danger');
  });

  it('asks before restoring and does nothing on Cancel', async () => {
    open('backup');
    fireEvent.change(restorePath(), { target: { value: 'C:/r.dbbak' } });

    confirm.mockReturnValue(false);
    await click(restoreButton());
    expect(api().phase6.restoreBackup).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0][0]).toContain('"shop"');
    expect(confirm.mock.calls[0][0]).not.toContain('deleted');

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByTestId('checkbox-restore-drop'));
    await click(restoreButton());
    expect(confirm.mock.calls[1][0]).toContain('will be deleted');
    expect(api().phase6.restoreBackup).toHaveBeenCalledWith(
      expect.objectContaining({ database: 'shop', filePath: 'C:/r.dbbak', dropExisting: true })
    );
    expect(
      within(screen.getByTestId('box-restore')).getByTestId('backup-restore-summary')
    ).toHaveTextContent('Restore');
  });

  it('still backs up with an empty path and reports inside the Back Up box', async () => {
    open('backup');
    await click(screen.getByTestId('btn-create-backup'));
    expect(api().phase6.createBackup).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: undefined })
    );
    expect(
      within(screen.getByTestId('box-backup')).getByTestId('backup-restore-summary')
    ).toHaveTextContent('Backup');
  });

  it('marks a failed backup as an error', async () => {
    api().phase6.createBackup = vi.fn(async () => ({
      success: false,
      tableCount: 0,
      totalRows: 0,
      bytesWritten: 0,
      executionTimeMs: 1,
      error: 'disk full',
    }));
    open('backup');
    await click(screen.getByTestId('btn-create-backup'));
    expect(screen.getByTestId('backup-restore-summary')).toHaveClass('p6-result-banner', 'error');
  });
});

describe('Server Monitor banners', () => {
  const openMonitor = async () => {
    await act(async () => {
      render(
        <AdminDiagnosticsModal isOpen sessionId="sess-1" database="shop" dialect="mysql" initialTab="monitor" onClose={() => {}} />
      );
    });
  };

  it.each([
    [{ success: true, message: 'Killed 7' }, 'monitor-kill-status', 'success'],
    [{ success: false, error: 'denied' }, 'admin-error-banner', 'error'],
  ])('styles the kill result %o with an existing banner class', async (result, testId, kind) => {
    api().phase6.killProcess = vi.fn(async () => result);
    api().phase6.getServerMonitor = vi.fn(async () => ({
      success: true,
      processes: [{ id: 7, user: 'root', host: 'localhost', command: 'Query', time: 1, state: '', info: 'x' }],
      variables: [],
      statusMetrics: [],
    }));
    await openMonitor();
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-refresh-monitor'));
    });
    fireEvent.click(await screen.findByTestId('btn-request-kill-7'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-kill-process-7'));
    });
    expect(await screen.findByTestId(testId)).toHaveClass('p6-result-banner', kind);
  });
});

describe('Find and kill-confirm banners', () => {
  it('styles the regex error, the result summary and the kill confirmation', async () => {
    mockFind();
    const view = open('find');
    type('x');
    await pressEnter();
    expect(screen.getByTestId('find-summary')).toHaveClass('p6-result-banner', 'info');

    fireEvent.click(screen.getByLabelText(/regex/i));
    type('(');
    expect(screen.getByTestId('find-regex-error')).toHaveClass('p6-result-banner', 'error');
    view.unmount();

    api().phase6.getServerMonitor = vi.fn(async () => ({
      success: true,
      processes: [{ id: 7, user: 'root', command: 'Query', timeSec: 1 }],
      variables: [],
      statusMetrics: [],
    }));
    render(<AdminDiagnosticsModal isOpen sessionId="sess-1" database="shop" dialect="mysql" initialTab="monitor" onClose={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-refresh-monitor'));
    });
    fireEvent.click(screen.getByTestId('btn-request-kill-7'));
    expect(screen.getByTestId('kill-confirm-banner')).toHaveClass('p6-result-banner', 'error');
  });
});
