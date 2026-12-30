import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TableSchemaDesigner } from '../../src/renderer/components/designer/TableSchemaDesigner';
import type { WorkspaceTab } from '../../src/shared/types/workspace';

const newTableTab = (database?: string): WorkspaceTab => ({
  id: 'designer-new-1',
  title: 'new_table',
  type: 'designer',
  environment: 'dev',
  connectionId: 'sess-1',
  connectionName: 'Local MySQL',
  database,
  data: { sessionId: 'sess-1', database, dialect: 'mysql' },
});

describe('New table: the database it is created in', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the connection and database it will be created in', () => {
    render(<TableSchemaDesigner tab={newTableTab('shop_db')} />);
    expect(screen.getByTestId('designer-target').textContent).toBe('in Local MySQL › shop_db');
  });

  it('with no database in view, asks for one before Apply and creates the table there', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'listDatabases').mockResolvedValue(['shop_db', 'hr_db']);
    const apply = vi
      .spyOn(window.unwalldbApi.designer, 'applySchemaDiff')
      .mockResolvedValue({ success: true, executedCount: 1 });
    render(<TableSchemaDesigner tab={newTableTab()} />);

    const save = screen.getByTestId('designer-save-btn');
    expect(save).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('option', { name: 'hr_db' })).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('designer-target-db'), { target: { value: 'hr_db' } });
    expect(save).not.toBeDisabled();
    fireEvent.click(save);

    await waitFor(() => expect(apply).toHaveBeenCalled());
    expect(apply.mock.calls[0][2]).toBe('hr_db');
    await waitFor(() => expect(screen.getByTestId('designer-target').textContent).toBe('in Local MySQL › hr_db'));
  });
});
