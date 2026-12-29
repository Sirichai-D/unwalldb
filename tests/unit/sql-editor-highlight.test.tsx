import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SQLEditorPane } from '../../src/renderer/components/query/SQLEditorPane';
import { ConnectionProvider } from '../../src/renderer/contexts/ConnectionContext';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { DatabaseDialect } from '../../src/shared/types/connection';
import { sqlEditor } from '../helpers/sql-editor';

describe('SQLEditorPane highlighting', () => {
  const renderEditor = (initialSql: string, dialect: DatabaseDialect) =>
    render(
      <ConnectionProvider>
        <WorkspaceProvider>
          <SQLEditorPane
            tab={{ id: 'hl', title: 'Query', type: 'query', connectionId: 'c', data: { dialect } } as unknown as WorkspaceTab}
            initialSql={initialSql}
          />
        </WorkspaceProvider>
      </ConnectionProvider>
    );
  const texts = (kind: string) =>
    [...sqlEditor().contentDOM.querySelectorAll(`.sql-hl-${kind}`)].map((el) => el.textContent);

  it('colours keywords and strings, with backslash escapes for MySQL', () => {
    renderEditor("select 'it\\'s' from t", 'mysql');
    expect(texts('keyword')).toEqual(['select', 'from']);
    expect(texts('string')).toEqual(["'it\\'s'"]);
  });

  it('highlights by the dialect of the tab', () => {
    renderEditor("select j #> 'C:\\' from t", 'postgres');
    expect(texts('comment')).toEqual([]);
    expect(texts('string')).toEqual(["'C:\\'"]);
  });

  it('keeps highlighting SQL of 60 KB', () => {
    const sql = "select 'x' from t;\n".repeat(3_300);
    expect(sql.length).toBeGreaterThan(60 * 1024);
    renderEditor(sql, 'mysql');
    // only the lines near the viewport are in the DOM
    expect(texts('keyword')).toContain('select');
    expect(texts('string')).toContain("'x'");
  });
});
