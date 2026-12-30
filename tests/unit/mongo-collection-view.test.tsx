// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { getValue } from '../helpers/sql-editor';
import { thaiCtrl } from '../helpers/thai-key';

describe('MongoDB collection tab: document view', () => {
  let api: any;

  beforeEach(() => {
    window.localStorage.clear();
    api = window.unwalldbApi as any;
    api.connection.listProfiles = vi.fn(async () => [{ id: 'p', name: 'P', dialect: 'mongodb', host: 'h' }]);
    api.connection.connect = vi.fn(async () => ({ sessionId: 's', serverInfo: { version: '7', dialect: 'mongodb' } }));
    api.connection.listDatabases = vi.fn(async () => ['shop']);
    api.table.listObjects = vi.fn(async () => [{ name: 'people', kind: 'collection' }]);
    api.mongoDocuments.find = vi.fn(async () => ({
      success: true,
      documents: [{ id: '{"$oid":"66a1000000000000000000a1"}', text: '{\n  "_id": {"$oid": "66a1000000000000000000a1"},\n  "name": "Ann"\n}' }],
      total: 1,
      isEstimate: true,
      hasMore: false,
    }));
  });

  const openCollection = async () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    fireEvent.doubleClick(await screen.findByTestId('sidebar-conn-p'));
    fireEvent.doubleClick(await screen.findByTestId('sidebar-db-p-shop'));
    fireEvent.doubleClick(await screen.findByTestId('sidebar-table-shop-people'));
    await screen.findByTestId('mongo-doc');
  };

  it('opens documents first, and switches to the table view and back', async () => {
    await openCollection();
    expect(screen.getByTestId('mongo-doc').textContent).toContain('Ann');
    expect(screen.queryByTestId('virtual-data-grid')).toBeNull();

    fireEvent.click(screen.getByTestId('mongo-view-table'));
    expect(screen.getByTestId('virtual-data-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('mongo-doc')).toBeNull();

    fireEvent.click(screen.getByTestId('mongo-view-documents'));
    await screen.findByTestId('mongo-doc');
  });

  it('shows invalid filter JSON inline and sends no request', async () => {
    await openCollection();
    api.mongoDocuments.find.mockClear();

    fireEvent.change(screen.getByTestId('mongo-filter'), { target: { value: '{ age: ' } });
    fireEvent.click(screen.getByTestId('mongo-apply'));

    expect(screen.getByTestId('mongo-query-error').textContent).toMatch(/filter is not valid json/i);
    expect(api.mongoDocuments.find).not.toHaveBeenCalled();
  });

  it('asks before an unsaved edit is dropped by switching views', async () => {
    await openCollection();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByTestId('mongo-editor'), { target: { value: '{ "name": "Bob" }' } });

    fireEvent.click(screen.getByTestId('mongo-view-table'));
    const dialog = screen.getByTestId('confirm-dialog');
    expect(screen.queryByTestId('virtual-data-grid')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByTestId<HTMLTextAreaElement>('mongo-editor').value).toBe('{ "name": "Bob" }');
  });

  it('keeps the edited text and shows the error when saving fails', async () => {
    api.mongoDocuments.replace = vi.fn(async () => ({ success: false, error: 'changed by someone else' }));
    await openCollection();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByTestId('mongo-editor'), { target: { value: '{ "name": "Bob" }' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByTestId('mongo-editor-error').textContent).toContain('someone else'));
    expect(screen.getByTestId<HTMLTextAreaElement>('mongo-editor').value).toBe('{ "name": "Bob" }');
  });

  it('saves with Ctrl+S on the Thai layout', async () => {
    api.mongoDocuments.insert = vi.fn(async () => ({ success: true }));
    await openCollection();
    fireEvent.click(screen.getByTestId('mongo-add'));
    fireEvent.change(screen.getByTestId('mongo-editor'), { target: { value: '{ "name": "Bob" }' } });
    fireEvent.keyDown(window, thaiCtrl('s'));

    expect(api.mongoDocuments.insert).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('mongo-editor')).toBeNull());
  });

  it('inserts once when Save is clicked twice', async () => {
    let finish!: (res: unknown) => void;
    api.mongoDocuments.insert = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    await openCollection();
    fireEvent.click(screen.getByTestId('mongo-add'));
    fireEvent.change(screen.getByTestId('mongo-editor'), { target: { value: '{ "name": "Bob" }' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    fireEvent.click(save);

    expect(api.mongoDocuments.insert).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mongo-editor')).toBeDisabled();
    finish({ success: true });
    await waitFor(() => expect(screen.queryByTestId('mongo-editor')).toBeNull());
  });

  it('cannot edit or delete a document without _id', async () => {
    api.mongoDocuments.find = vi.fn(async () => ({
      success: true,
      documents: [{ id: '', text: '{ "name": "Ann" }' }],
      hasMore: false,
    }));
    await openCollection();

    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('disables writing on a read-only profile', async () => {
    api.connection.listProfiles = vi.fn(async () => [{ id: 'p', name: 'P', dialect: 'mongodb', host: 'h', readOnly: true }]);
    await openCollection();

    expect(screen.getByTestId('mongo-add')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('opens a find command from the sidebar menu', async () => {
    await openCollection();
    fireEvent.contextMenu(screen.getByTestId('sidebar-table-shop-people'));
    fireEvent.click(screen.getByTestId('ctx-tbl-query'));
    expect(getValue(screen.getByTestId('sql-code-editor'))).toBe('{"find":"people","limit":100}');
  });

  it('opens New Query with a find command', async () => {
    await openCollection();
    fireEvent.click(screen.getByTestId('mongo-new-query'));
    expect(getValue(screen.getByTestId('sql-code-editor'))).toBe('{"find":"people","limit":100}');
  });
});
