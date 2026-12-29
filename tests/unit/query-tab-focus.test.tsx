import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { ConnectionProvider } from '../../src/renderer/contexts/ConnectionContext';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { sqlEditor } from '../helpers/sql-editor';

describe('New query tab focus', () => {
  it('focuses the editor when a query tab is opened', async () => {
    await act(async () => {
      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>
      );
    });
    const button = screen.getByTestId('toolbar-new-query-btn');
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(sqlEditor(screen.getByTestId('sql-editor-pane')).contentDOM);
  });

  it('does not take focus when mounted in an inert (hidden) tab', async () => {
    await act(async () => {
      render(
        <ConnectionProvider>
          <WorkspaceProvider>
            <div inert>
              <SQLEditorPane
                tab={{ id: 'q', title: 'Q', type: 'query', environment: 'dev', isDirty: false }}
              />
            </div>
          </WorkspaceProvider>
        </ConnectionProvider>
      );
    });
    expect(document.activeElement).toBe(document.body);
  });
  it('puts the caret after prefilled SQL', async () => {
    const sql = 'SELECT * FROM `customers` LIMIT 100;';
    await act(async () => {
      render(
        <ConnectionProvider>
          <WorkspaceProvider>
            <SQLEditorPane
              tab={{ id: 'q2', title: 'Q', type: 'query', environment: 'dev', isDirty: false }}
              initialSql={sql}
            />
          </WorkspaceProvider>
        </ConnectionProvider>
      );
    });
    const editor = sqlEditor(screen.getByTestId('sql-editor-pane'));
    expect(document.activeElement).toBe(editor.contentDOM);
    expect(editor.state.selection.main.from).toBe(sql.length);
    expect(editor.state.selection.main.to).toBe(sql.length);
  });
});
