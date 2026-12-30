import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  DuplicateTableModal,
  TruncateTableModal,
  TableMaintenanceModal,
} from '../../src/renderer/components/quick-ops';

describe('Unit: Quick Table Operations UI Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ==========================================================================
  // Suite A: DuplicateTableModal
  // ==========================================================================
  describe('DuplicateTableModal', () => {
    it('1. does not render when isOpen is false', () => {
      const { container } = render(
        <DuplicateTableModal
          isOpen={false}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={vi.fn()}
        />
      );
      expect(container.firstChild).toBeNull();
    });

    it('2. renders open modal with defaults (source_copy, structure_only)', () => {
      render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={vi.fn()}
        />
      );

      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Duplicate Table' })).toBeInTheDocument();
      const input = screen.getByTestId('duplicate-target-table-input') as HTMLInputElement;
      expect(input.value).toBe('users_copy');

      const radioStructureOnly = screen.getByTestId(
        'duplicate-mode-structure-only'
      ) as HTMLInputElement;
      const radioStructureAndData = screen.getByTestId(
        'duplicate-mode-structure-and-data'
      ) as HTMLInputElement;

      expect(radioStructureOnly.checked).toBe(true);
      expect(radioStructureAndData.checked).toBe(false);

      const submitBtn = screen.getByTestId('duplicate-submit-btn');
      expect(submitBtn).not.toBeDisabled();
    });

    it('3. allows switching mode between structure_only and structure_and_data', async () => {
      render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={vi.fn()}
        />
      );

      const radioStructureAndData = screen.getByTestId(
        'duplicate-mode-structure-and-data'
      ) as HTMLInputElement;
      await act(async () => {
        fireEvent.click(radioStructureAndData);
      });

      expect(radioStructureAndData.checked).toBe(true);
      const radioStructureOnly = screen.getByTestId(
        'duplicate-mode-structure-only'
      ) as HTMLInputElement;
      expect(radioStructureOnly.checked).toBe(false);
    });

    it('4. displays validation error and disables submit button when target name is empty', async () => {
      render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('duplicate-target-table-input');
      const submitBtn = screen.getByTestId('duplicate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: '   ' } });
      });

      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name cannot be empty.'
      );
      expect(submitBtn).toBeDisabled();
    });

    it('5. displays validation error when target name equals source name', async () => {
      render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('duplicate-target-table-input');
      const submitBtn = screen.getByTestId('duplicate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: 'users' } });
      });

      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name must differ from source table name.'
      );
      expect(submitBtn).toBeDisabled();
    });

    it('6. invokes quickOps.duplicateTable and triggers onSuccess on valid submission', async () => {
      const onClose = vi.fn();
      const onSuccess = vi.fn();

      render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={onClose}
          onSuccess={onSuccess}
        />
      );

      const input = screen.getByTestId('duplicate-target-table-input');
      await act(async () => {
        fireEvent.change(input, { target: { value: 'users_archive' } });
      });

      const radioStructureAndData = screen.getByTestId('duplicate-mode-structure-and-data');
      await act(async () => {
        fireEvent.click(radioStructureAndData);
      });

      const submitBtn = screen.getByTestId('duplicate-submit-btn');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      await waitFor(() => {
        expect(window.unwalldbApi.quickOps.duplicateTable).toHaveBeenCalledWith({
          sourceSessionId: 'sess-1',
          sourceDatabase: 'mydb',
          sourceTable: 'users',
          targetTable: 'users_archive',
          mode: 'structure_and_data',
        });
        expect(onSuccess).toHaveBeenCalledWith(
          'users_archive',
          expect.stringContaining('users_archive')
        );
        expect(onClose).toHaveBeenCalled();
      });
    });

    it('7. displays error alert when quickOps.duplicateTable fails', async () => {
      vi.mocked(window.unwalldbApi.quickOps.duplicateTable).mockRejectedValueOnce(
        new Error('Target table already exists.')
      );

      render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={vi.fn()}
        />
      );

      const submitBtn = screen.getByTestId('duplicate-submit-btn');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      await waitFor(() => {
        const errorAlert = screen.getByTestId('duplicate-error-alert');
        expect(errorAlert).toBeInTheDocument();
        expect(errorAlert).toHaveTextContent('Target table already exists.');
      });
    });

    it('8. handles dismissal via Cancel button, Close button, Escape, and Overlay backdrop click', async () => {
      const onClose = vi.fn();
      const { rerender } = render(
        <DuplicateTableModal
          isOpen={true}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={onClose}
        />
      );

      // Cancel button
      fireEvent.click(screen.getByTestId('duplicate-cancel-btn'));
      expect(onClose).toHaveBeenCalledTimes(1);

      // Close button (✕)
      fireEvent.click(screen.getByTestId('duplicate-close-btn'));
      expect(onClose).toHaveBeenCalledTimes(2);

      // Overlay backdrop click should NOT dismiss
      fireEvent.click(screen.getByTestId('duplicate-table-overlay'));
      expect(onClose).toHaveBeenCalledTimes(2);

      // Escape key
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(3);

      rerender(
        <DuplicateTableModal
          isOpen={false}
          sourceSessionId="sess-1"
          sourceDatabase="mydb"
          sourceTable="users"
          onClose={onClose}
        />
      );
    });
  });

  // ==========================================================================
  // Suite B: TruncateTableModal
  // ==========================================================================
  describe('TruncateTableModal', () => {
    it('9. does not render when isOpen is false', () => {
      const { container } = render(
        <TruncateTableModal
          isOpen={false}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          onClose={vi.fn()}
        />
      );
      expect(container.firstChild).toBeNull();
    });

    it('10. requires type-to-confirm barrier in development mode (POP-05)', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="development"
          onClose={vi.fn()}
        />
      );

      const banner = screen.getByTestId('truncate-env-banner');
      expect(banner).toHaveClass('info-dev');
      const confirmInput = screen.getByTestId('truncate-confirm-input');
      expect(confirmInput).toBeInTheDocument();

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      expect(submitBtn).toBeDisabled();

      await act(async () => {
        fireEvent.change(confirmInput, { target: { value: 'orders' } });
      });
      expect(submitBtn).not.toBeDisabled();
    });

    it('11. renders in staging mode with staging warning banner and type-to-confirm', () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="staging"
          onClose={vi.fn()}
        />
      );

      const banner = screen.getByTestId('truncate-env-banner');
      expect(banner).toHaveClass('warning-staging');
      expect(screen.getByTestId('truncate-confirm-input')).toBeInTheDocument();

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      expect(submitBtn).toBeDisabled();
    });

    it('12. enforces type-to-confirm barrier in production environment', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const banner = screen.getByTestId('truncate-env-banner');
      expect(banner).toHaveClass('critical-prod');

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      expect(submitBtn).toBeDisabled();

      const confirmInput = screen.getByTestId('truncate-confirm-input');

      // Mismatched name
      await act(async () => {
        fireEvent.change(confirmInput, { target: { value: 'Orders' } });
      });

      expect(screen.getByTestId('truncate-mismatch-msg')).toHaveTextContent(
        'Table name mismatch'
      );
      expect(submitBtn).toBeDisabled();

      // Exact match
      await act(async () => {
        fireEvent.change(confirmInput, { target: { value: 'orders' } });
      });

      expect(screen.queryByTestId('truncate-mismatch-msg')).toBeNull();
      expect(screen.getByTestId('truncate-match-msg')).toHaveTextContent(
        'Table name confirmed ✓'
      );
      expect(submitBtn).not.toBeDisabled();
    });

    it('13. supports bypassForeignKeyChecks toggle', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="dev"
          onClose={vi.fn()}
        />
      );

      const checkbox = screen.getByTestId('truncate-bypass-fk-checkbox') as HTMLInputElement;
      expect(checkbox.checked).toBe(false);

      await act(async () => {
        fireEvent.click(checkbox);
      });

      expect(checkbox.checked).toBe(true);

      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      await waitFor(() => {
        expect(window.unwalldbApi.quickOps.truncateTable).toHaveBeenCalledWith({
          sessionId: 'sess-1',
          database: 'mydb',
          table: 'orders',
          bypassForeignKeyChecks: true,
        });
      });
    });

    it('14. triggers onSuccess and onClose on successful truncate', async () => {
      const onClose = vi.fn();
      const onSuccess = vi.fn();

      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="dev"
          onClose={onClose}
          onSuccess={onSuccess}
        />
      );

      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      await waitFor(() => {
        expect(onSuccess).toHaveBeenCalledWith('orders', expect.any(String));
        expect(onClose).toHaveBeenCalled();
      });
    });

    it('15. displays error alert when truncate fails', async () => {
      vi.mocked(window.unwalldbApi.quickOps.truncateTable).mockRejectedValueOnce(
        new Error('Foreign key constraint fails.')
      );

      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="dev"
          onClose={vi.fn()}
        />
      );

      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      await waitFor(() => {
        const errorAlert = screen.getByTestId('truncate-error-alert');
        expect(errorAlert).toBeInTheDocument();
        expect(errorAlert).toHaveTextContent('Foreign key constraint fails.');
      });
    });

    it('16. handles dismissal via Cancel, Close button, Escape, and Overlay backdrop click', () => {
      const onClose = vi.fn();
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          environment="dev"
          onClose={onClose}
        />
      );

      fireEvent.click(screen.getByTestId('truncate-cancel-btn'));
      expect(onClose).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId('truncate-close-btn'));
      expect(onClose).toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByTestId('truncate-table-overlay'));
      expect(onClose).toHaveBeenCalledTimes(2);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(3);
    });
  });

  // ==========================================================================
  // Suite C: TableMaintenanceModal
  // ==========================================================================
  describe('TableMaintenanceModal', () => {
    it('17. does not render when isOpen is false', () => {
      const { container } = render(
        <TableMaintenanceModal
          isOpen={false}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );
      expect(container.firstChild).toBeNull();
    });

    it('18. displays dialect capabilities for MySQL (ANALYZE, CHECK, OPTIMIZE, REPAIR enabled, VACUUM unsupported)', () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      expect(screen.getByTestId('maintenance-status-badge-analyze')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-check')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-optimize')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-repair')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-vacuum')).toHaveTextContent(
        'Use OPTIMIZE TABLE instead'
      );

      const vacuumRadio = screen.getByTestId('maintenance-op-radio-vacuum') as HTMLInputElement;
      expect(vacuumRadio).toBeDisabled();
    });

    it('19. displays dialect capabilities for PostgreSQL (ANALYZE, VACUUM enabled; CHECK, OPTIMIZE, REPAIR disabled)', () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="postgres"
          onClose={vi.fn()}
        />
      );

      expect(screen.getByTestId('maintenance-status-badge-analyze')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-vacuum')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-check')).toHaveTextContent(
        'Not supported in PostgreSQL'
      );
      expect(screen.getByTestId('maintenance-status-badge-optimize')).toHaveTextContent(
        'Use VACUUM instead'
      );
      expect(screen.getByTestId('maintenance-status-badge-repair')).toHaveTextContent(
        'Not supported in PostgreSQL'
      );

      const checkRadio = screen.getByTestId('maintenance-op-radio-check') as HTMLInputElement;
      expect(checkRadio).toBeDisabled();
    });

    it('20. displays dialect capabilities for SQLite (ANALYZE, CHECK, OPTIMIZE, VACUUM enabled; REPAIR disabled)', () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database=""
          table="users"
          dialect="sqlite"
          onClose={vi.fn()}
        />
      );

      expect(screen.getByTestId('maintenance-status-badge-analyze')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-check')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-optimize')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-vacuum')).toHaveTextContent(
        'Supported'
      );
      expect(screen.getByTestId('maintenance-status-badge-repair')).toHaveTextContent(
        'Not supported in SQLite'
      );

      const repairRadio = screen.getByTestId('maintenance-op-radio-repair') as HTMLInputElement;
      expect(repairRadio).toBeDisabled();
    });

    it('21. allows switching supported operations', async () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      const optimizeRadio = screen.getByTestId(
        'maintenance-op-radio-optimize'
      ) as HTMLInputElement;
      await act(async () => {
        fireEvent.click(optimizeRadio);
      });

      expect(optimizeRadio.checked).toBe(true);
    });

    it('22. executes maintenance operation and displays results in table grid', async () => {
      const onSuccess = vi.fn();
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="mysql"
          onClose={vi.fn()}
          onSuccess={onSuccess}
        />
      );

      const runBtn = screen.getByTestId('run-maintenance-btn');
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        expect(window.unwalldbApi.quickOps.maintainTable).toHaveBeenCalledWith({
          sessionId: 'sess-1',
          database: 'mydb',
          table: 'users',
          operation: 'ANALYZE',
        });
        expect(screen.getByTestId('maintenance-results-table')).toBeInTheDocument();
        expect(screen.getByTestId('maintenance-result-row-0')).toBeInTheDocument();
        expect(onSuccess).toHaveBeenCalled();
      });
    });

    it('23. displays error alert when maintenance execution throws an error', async () => {
      vi.mocked(window.unwalldbApi.quickOps.maintainTable).mockRejectedValueOnce(
        new Error('Table is locked by another process.')
      );

      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      const runBtn = screen.getByTestId('run-maintenance-btn');
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        const errorAlert = screen.getByTestId('maintenance-error-alert');
        expect(errorAlert).toBeInTheDocument();
        expect(errorAlert).toHaveTextContent('Table is locked by another process.');
      });
    });

    it('24. handles dismissal via Cancel/Close button, close icon, Escape, and Overlay click', () => {
      const onClose = vi.fn();
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="users"
          dialect="mysql"
          onClose={onClose}
        />
      );

      fireEvent.click(screen.getByTestId('maintenance-cancel-btn'));
      expect(onClose).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId('maintenance-close-btn'));
      expect(onClose).toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByTestId('table-maintenance-overlay'));
      expect(onClose).toHaveBeenCalledTimes(2);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(3);
    });
  });
});
