// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { maskPasswords } from '../../src/main/services/logger/history-logger';
import { getValue, type as typeSql } from '../helpers/sql-editor';

describe('B5: passwords typed in SQL', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it.each([
    "CREATE USER 'a'@'%' IDENTIFIED BY 'S3cret'",
    "ALTER USER a IDENTIFIED WITH mysql_native_password BY 'S3cret'",
    "SET PASSWORD FOR 'a'@'%' = 'S3cret'",
    "CHANGE MASTER TO MASTER_HOST = 'h', MASTER_PASSWORD = 'S3cret'",
    "CHANGE REPLICATION SOURCE TO SOURCE_PASSWORD='S3cret'",
    "CREATE ROLE a WITH LOGIN PASSWORD 'S3cret'",
    "ALTER ROLE a ENCRYPTED PASSWORD 'S3cret'",
    "CREATE SUBSCRIPTION s CONNECTION 'host=h password=S3cret dbname=d' PUBLICATION p",
    "ALTER SUBSCRIPTION s CONNECTION 'host=h password = ''S3cret two'' dbname=d'",
    "CREATE SUBSCRIPTION s CONNECTION 'host=h password=''S3\\''cret'' dbname=d' PUBLICATION p",
    "CREATE SUBSCRIPTION s CONNECTION E'host=h password=\\'S3cret two\\'' PUBLICATION p",
    "CREATE SUBSCRIPTION s CONNECTION 'host=h password=S3\\ cret' PUBLICATION p",
  ])('masks %s', (sql) => {
    const masked = maskPasswords(sql);
    expect(masked).not.toContain('S3cret');
    expect(masked).not.toContain('two');
    expect(masked).not.toContain('cret');
    expect(masked).toContain('***');
  });

  it.each([
    "SELECT * FROM users WHERE password = 'keep' AND note = 'password=keep'",
    "UPDATE t SET name = 'keep' WHERE source_password_hint = 'keep'",
  ])('leaves other strings alone: %s', (sql) => {
    expect(maskPasswords(sql)).toBe(sql);
  });

  it('keeps the rest of a connection string', () => {
    expect(maskPasswords("CONNECTION 'host=h password=x dbname=d'")).toBe("CONNECTION 'host=h password=*** dbname=d'");
  });

  const stored = () => window.localStorage.getItem('unwalldb:query-history') ?? '';
  const openHistory = () => {
    render(<ThemeProvider><App /></ThemeProvider>);
    fireEvent.click(screen.getByTestId('tab-add-button'));
    const run = (sql: string) => {
      typeSql(sql, screen.getByTestId('sql-code-editor'));
      fireEvent.click(screen.getByTestId('sql-run-btn'));
    };
    typeSql('SELECT 1', screen.getByTestId('sql-code-editor'));
    fireEvent.click(screen.getByTestId('btn-toggle-history-drawer'));
    return { run, drawer: () => within(screen.getByTestId('query-history-drawer')) };
  };

  it('stores a masked entry that cannot be run, and loads it for retyping', async () => {
    const { run, drawer } = openHistory();
    run("ALTER USER a IDENTIFIED BY 'S3cret'");
    await waitFor(() => expect(stored()).toContain('ALTER USER'));

    expect(stored()).not.toContain('S3cret');
    const runButton = drawer().getByRole('button', { name: 'Run' });
    expect(runButton).toBeDisabled();
    expect(runButton.getAttribute('title')).toMatch(/password/i);

    fireEvent.click(drawer().getByRole('button', { name: 'Load' }));
    expect(getValue(screen.getByTestId('sql-code-editor'))).toBe("ALTER USER a IDENTIFIED BY '***'");
    expect(screen.getByTestId('status-bar').textContent).toMatch(/type the password again/i);

    // run unchanged from the editor: the entry must still be refused in history
    await waitFor(() => expect(screen.getByTestId('sql-run-btn')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('sql-run-btn'));
    await waitFor(() => expect(window.unwalldbApi.query.execute).toHaveBeenCalledTimes(2));
    expect(drawer().getByRole('button', { name: 'Run' })).toBeDisabled();
  });

  it('masks entries already stored in plain text', () => {
    window.localStorage.setItem(
      'unwalldb:query-history',
      JSON.stringify([{ id: 'old', sql: "CREATE ROLE a PASSWORD 'S3cret'", ts: 1 }])
    );
    const { drawer } = openHistory();

    expect(stored()).not.toContain('S3cret');
    expect(drawer().getByRole('button', { name: 'Run' })).toBeDisabled();
  });
});
