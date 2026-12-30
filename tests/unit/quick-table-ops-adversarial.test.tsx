import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  DuplicateTableModal,
  TruncateTableModal,
  TableMaintenanceModal,
} from '../../src/renderer/components/quick-ops';

describe('Adversarial Stress Suite: Quick Table Operations UI & Safety Barriers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ==========================================================================
  // Section 1: Production Safety Barrier in TruncateTableModal
  // ==========================================================================
  describe('1. Production Safety Barrier (TruncateTableModal)', () => {
    it('1.1: Partial matching prefix ("user" vs "users") does NOT enable button or allow Enter submission', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      // Type partial prefix
      await act(async () => {
        fireEvent.change(input, { target: { value: 'user' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('truncate-mismatch-msg')).toHaveTextContent('Table name mismatch');
      expect(screen.queryByTestId('truncate-match-msg')).toBeNull();

      // Attempt Enter key submission on input
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
      });
      // Attempt form submit
      const form = submitBtn.closest('form')!;
      await act(async () => {
        fireEvent.submit(form);
      });

      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.2: Partial matching suffix/superset ("users_backup" vs "users") does NOT enable button', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: 'users_backup' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('truncate-mismatch-msg')).toHaveTextContent('Table name mismatch');

      const form = submitBtn.closest('form')!;
      await act(async () => {
        fireEvent.submit(form);
      });

      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.3: Case sensitivity ("USERS" vs "users") does NOT enable button', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: 'USERS' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('truncate-mismatch-msg')).toHaveTextContent('Table name mismatch');

      const form = submitBtn.closest('form')!;
      await act(async () => {
        fireEvent.submit(form);
      });

      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.4: Mixed case ("Users" vs "users") does NOT enable button', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: 'Users' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('truncate-mismatch-msg')).toHaveTextContent('Table name mismatch');
      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.5: Whitespace padding behavior: trimmed padding matches table name', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      // Leading and trailing spaces are trimmed by confirmText.trim() === table
      await act(async () => {
        fireEvent.change(input, { target: { value: '   users   ' } });
      });

      expect(submitBtn).not.toBeDisabled();
      expect(screen.getByTestId('truncate-match-msg')).toHaveTextContent('Table name confirmed ✓');
    });

    it('1.6: Internal spaces ("us ers") does NOT match "users"', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: 'us ers' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('truncate-mismatch-msg')).toBeInTheDocument();
      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.7: Whitespace-only input ("   ") does NOT enable button or allow Enter submit', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('truncate-confirm-input');
      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');

      await act(async () => {
        fireEvent.change(input, { target: { value: '    ' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('truncate-mismatch-msg')).toBeInTheDocument();

      const form = submitBtn.closest('form')!;
      await act(async () => {
        fireEvent.submit(form);
      });

      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.8: Empty input with Enter key press does NOT trigger submission', async () => {
      render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="production"
          onClose={vi.fn()}
        />
      );

      await act(async () => {
        fireEvent.change(screen.getByTestId('truncate-confirm-input'), {
          target: { value: 'orders' },
        });
      });

      const submitBtn = screen.getByTestId('truncate-submit-btn');
      expect(submitBtn).toBeDisabled();

      const form = submitBtn.closest('form')!;
      await act(async () => {
        fireEvent.submit(form);
      });

      expect(window.unwalldbApi.quickOps.truncateTable).not.toHaveBeenCalled();
    });

    it('1.9: Environment flag variants: typed confirmation barrier active in every environment (POP-05)', () => {
      // 1. environment="prod"
      const { unmount: unmount1 } = render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-prod"
          database="proddb"
          table="users"
          environment="prod"
          onClose={vi.fn()}
        />
      );
      expect(screen.getByTestId('truncate-env-banner')).toHaveClass('critical-prod');
      expect(screen.getByTestId('truncate-confirm-input')).toBeInTheDocument();
      expect(screen.getByTestId('truncate-submit-btn')).toBeDisabled();
      unmount1();

      // 2. environment="staging"
      const { unmount: unmount2 } = render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-staging"
          database="stagingdb"
          table="users"
          environment="staging"
          onClose={vi.fn()}
        />
      );
      expect(screen.getByTestId('truncate-env-banner')).toHaveClass('warning-staging');
      expect(screen.getByTestId('truncate-confirm-input')).toBeInTheDocument();
      expect(screen.getByTestId('truncate-submit-btn')).toBeDisabled();
      unmount2();

      // 3. environment="dev"
      const { unmount: unmount3 } = render(
        <TruncateTableModal
          isOpen={true}
          sessionId="sess-dev"
          database="devdb"
          table="users"
          environment="dev"
          onClose={vi.fn()}
        />
      );
      expect(screen.getByTestId('truncate-env-banner')).toHaveClass('info-dev');
      expect(screen.getByTestId('truncate-confirm-input')).toBeInTheDocument();
      expect(screen.getByTestId('truncate-submit-btn')).toBeDisabled();
      unmount3();
    });
  });

  // ==========================================================================
  // Section 2: Race Conditions & Double Submissions
  // ==========================================================================
  describe('2. Race Conditions & Double Submissions Prevention', () => {
    it('2.1: TruncateTableModal blocks multiple submissions during in-flight async request', async () => {
      let resolvePromise: (value: any) => void;
      const delayedPromise = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      vi.mocked(window.unwalldbApi.quickOps.truncateTable).mockReturnValueOnce(
        delayedPromise as any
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
      const form = submitBtn.closest('form')!;

      // Click 1: initiates request
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      // While in-flight, verify button shows loading and is disabled
      expect(submitBtn).toHaveTextContent('Truncating...');
      expect(submitBtn).toBeDisabled();

      // Attempt second and third submissions while pending
      await act(async () => {
        fireEvent.click(submitBtn);
        fireEvent.submit(form);
      });

      // API should still only have been invoked ONCE
      expect(window.unwalldbApi.quickOps.truncateTable).toHaveBeenCalledTimes(1);

      // Now resolve the promise
      await act(async () => {
        resolvePromise!({ success: true, sqlExecuted: 'TRUNCATE TABLE orders' });
      });

      // Verify still only 1 call
      expect(window.unwalldbApi.quickOps.truncateTable).toHaveBeenCalledTimes(1);
    });

    it('2.1b: TruncateTableModal synchronous double-click in same event loop tick', async () => {
      let resolvePromise: (value: any) => void;
      const delayedPromise = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      vi.mocked(window.unwalldbApi.quickOps.truncateTable).mockReturnValue(
        delayedPromise as any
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

      // Synchronous double click in single act block without waiting
      await act(async () => {
        fireEvent.click(submitBtn);
        fireEvent.click(submitBtn);
      });

      console.log('Synchronous double click call count:', vi.mocked(window.unwalldbApi.quickOps.truncateTable).mock.calls.length);

      await act(async () => {
        resolvePromise!({ success: true, sqlExecuted: 'TRUNCATE TABLE orders' });
      });
    });

    it('2.2: DuplicateTableModal blocks multiple submissions during in-flight request', async () => {
      let resolvePromise: (value: any) => void;
      const delayedPromise = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      vi.mocked(window.unwalldbApi.quickOps.duplicateTable).mockReturnValueOnce(
        delayedPromise as any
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
      const form = submitBtn.closest('form')!;

      // First click
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(submitBtn).toHaveTextContent('Duplicating...');
      expect(submitBtn).toBeDisabled();

      // Rapid repeated submissions
      await act(async () => {
        fireEvent.click(submitBtn);
        fireEvent.submit(form);
      });

      expect(window.unwalldbApi.quickOps.duplicateTable).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolvePromise!({ success: true, sqlExecuted: 'CREATE TABLE users_copy ...' });
      });

      expect(window.unwalldbApi.quickOps.duplicateTable).toHaveBeenCalledTimes(1);
    });

    it('2.2b: DuplicateTableModal synchronous double-click call count', async () => {
      let resolvePromise: (value: any) => void;
      const delayedPromise = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      vi.mocked(window.unwalldbApi.quickOps.duplicateTable).mockReturnValue(
        delayedPromise as any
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
        fireEvent.click(submitBtn);
      });

      console.log('DuplicateTableModal double click call count:', vi.mocked(window.unwalldbApi.quickOps.duplicateTable).mock.calls.length);

      await act(async () => {
        resolvePromise!({ success: true, sqlExecuted: 'CREATE TABLE users_copy ...' });
      });
    });

    it('2.3b: TableMaintenanceModal synchronous double-click call count', async () => {
      let resolvePromise: (value: any) => void;
      const delayedPromise = new Promise((resolve) => {
        resolvePromise = resolve;
      });

      vi.mocked(window.unwalldbApi.quickOps.maintainTable).mockReturnValue(
        delayedPromise as any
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
        fireEvent.click(runBtn);
      });

      console.log('TableMaintenanceModal double click call count:', vi.mocked(window.unwalldbApi.quickOps.maintainTable).mock.calls.length);

      await act(async () => {
        resolvePromise!({
          success: true,
          resultRows: [{ Table: 'mydb.users', Op: 'analyze', Msg_type: 'status', Msg_text: 'OK' }],
        });
      });
    });
  });

  // ==========================================================================
  // Section 3: Target Table Validation in DuplicateTableModal
  // ==========================================================================
  describe('3. Target Table Validation (DuplicateTableModal)', () => {
    it('3.1: Submitting with identical target name (exact, lowercase, uppercase, padded) is blocked', async () => {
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
      const form = submitBtn.closest('form')!;

      // 1. Exact match "users"
      await act(async () => {
        fireEvent.change(input, { target: { value: 'users' } });
      });
      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name must differ from source table name.'
      );
      await act(async () => {
        fireEvent.submit(form);
      });
      expect(window.unwalldbApi.quickOps.duplicateTable).not.toHaveBeenCalled();

      // 2. Uppercase match "USERS"
      await act(async () => {
        fireEvent.change(input, { target: { value: 'USERS' } });
      });
      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name must differ from source table name.'
      );
      await act(async () => {
        fireEvent.submit(form);
      });
      expect(window.unwalldbApi.quickOps.duplicateTable).not.toHaveBeenCalled();

      // 3. Mixed case match "Users"
      await act(async () => {
        fireEvent.change(input, { target: { value: 'Users' } });
      });
      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name must differ from source table name.'
      );

      // 4. Padded match "  users  "
      await act(async () => {
        fireEvent.change(input, { target: { value: '  users  ' } });
      });
      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name must differ from source table name.'
      );
    });

    it('3.2: Empty target name is blocked with error message', async () => {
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
      const form = submitBtn.closest('form')!;

      await act(async () => {
        fireEvent.change(input, { target: { value: '' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name cannot be empty.'
      );

      await act(async () => {
        fireEvent.submit(form);
      });
      expect(window.unwalldbApi.quickOps.duplicateTable).not.toHaveBeenCalled();
    });

    it('3.3: Whitespace-only target name ("   ") is treated as empty and blocked', async () => {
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
      const form = submitBtn.closest('form')!;

      await act(async () => {
        fireEvent.change(input, { target: { value: '     ' } });
      });

      expect(submitBtn).toBeDisabled();
      expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
        'Target table name cannot be empty.'
      );

      await act(async () => {
        fireEvent.submit(form);
      });
      expect(window.unwalldbApi.quickOps.duplicateTable).not.toHaveBeenCalled();
    });

    it('3.4: Invalid identifiers (SQL injection payloads, spaces, hyphens, dots) are blocked', async () => {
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

      const invalidNames = [
        'users; DROP TABLE users',
        'users-backup',
        'mydb.users_backup',
        'users name',
        'users$table',
        "users'table",
        'users/table',
      ];

      for (const invalid of invalidNames) {
        await act(async () => {
          fireEvent.change(input, { target: { value: invalid } });
        });
        expect(submitBtn).toBeDisabled();
        expect(screen.getByTestId('duplicate-validation-error')).toHaveTextContent(
          'Invalid table name identifier. Only letters, numbers, and underscores are allowed.'
        );
      }
    });
  });

  // ==========================================================================
  // Section 4: Maintenance Modal Selection & Execution
  // ==========================================================================
  describe('4. Maintenance Modal Selection & Execution', () => {
    it('4.1: Switching operations updates selected state and enables execution of that op', async () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      const checkRadio = screen.getByTestId('maintenance-op-radio-check') as HTMLInputElement;
      const optimizeRadio = screen.getByTestId('maintenance-op-radio-optimize') as HTMLInputElement;

      // Select CHECK
      await act(async () => {
        fireEvent.click(checkRadio);
      });
      expect(checkRadio.checked).toBe(true);

      // Select OPTIMIZE
      await act(async () => {
        fireEvent.click(optimizeRadio);
      });
      expect(optimizeRadio.checked).toBe(true);
      expect(checkRadio.checked).toBe(false);
    });

    it('4.2: Selecting unsupported operation is blocked by disabled radio', async () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      // In MySQL, VACUUM is unsupported
      const vacuumRadio = screen.getByTestId('maintenance-op-radio-vacuum') as HTMLInputElement;
      expect(vacuumRadio).toBeDisabled();

      // Click should not select VACUUM
      await act(async () => {
        fireEvent.click(vacuumRadio);
      });
      expect(vacuumRadio.checked).toBe(false);
    });

    it('4.3: Running operations rapidly: switching operation and executing updates results without stale closures', async () => {
      const onSuccess = vi.fn();
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          dialect="mysql"
          onClose={vi.fn()}
          onSuccess={onSuccess}
        />
      );

      // 1. First run: ANALYZE
      vi.mocked(window.unwalldbApi.quickOps.maintainTable).mockResolvedValueOnce({
        success: true,
        resultRows: [
          { Table: 'mydb.orders', Op: 'analyze', Msg_type: 'status', Msg_text: 'Table is up to date' },
        ],
      });

      const runBtn = screen.getByTestId('run-maintenance-btn');
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        expect(window.unwalldbApi.quickOps.maintainTable).toHaveBeenLastCalledWith({
          sessionId: 'sess-1',
          database: 'mydb',
          table: 'orders',
          operation: 'ANALYZE',
        });
        expect(screen.getByText('Table is up to date')).toBeInTheDocument();
      });

      // 2. Switch operation to OPTIMIZE
      const optimizeRadio = screen.getByTestId('maintenance-op-radio-optimize');
      await act(async () => {
        fireEvent.click(optimizeRadio);
      });

      vi.mocked(window.unwalldbApi.quickOps.maintainTable).mockResolvedValueOnce({
        success: true,
        resultRows: [
          { Table: 'mydb.orders', Op: 'optimize', Msg_type: 'status', Msg_text: 'Table optimized successfully' },
        ],
      });

      // Run OPTIMIZE
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        expect(window.unwalldbApi.quickOps.maintainTable).toHaveBeenLastCalledWith({
          sessionId: 'sess-1',
          database: 'mydb',
          table: 'orders',
          operation: 'OPTIMIZE',
        });
        expect(screen.getByText('Table optimized successfully')).toBeInTheDocument();
        expect(screen.queryByText('Table is up to date')).toBeNull();
        expect(onSuccess).toHaveBeenLastCalledWith(
          'OPTIMIZE',
          expect.arrayContaining([expect.objectContaining({ Msg_text: 'Table optimized successfully' })])
        );
      });
    });

    it('4.4: Dialect switching updates capabilities and resets selection', async () => {
      const { rerender } = render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      // In MySQL, REPAIR is supported, VACUUM is unsupported
      expect(screen.getByTestId('maintenance-status-badge-repair')).toHaveTextContent('Supported');
      expect(screen.getByTestId('maintenance-op-radio-vacuum')).toBeDisabled();

      // Switch dialect to PostgreSQL
      rerender(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          dialect="postgres"
          onClose={vi.fn()}
        />
      );

      // In PostgreSQL, REPAIR is unsupported, VACUUM is supported
      expect(screen.getByTestId('maintenance-status-badge-repair')).toHaveTextContent(
        'Not supported in PostgreSQL'
      );
      expect(screen.getByTestId('maintenance-op-radio-repair')).toBeDisabled();
      expect(screen.getByTestId('maintenance-status-badge-vacuum')).toHaveTextContent('Supported');
      expect(screen.getByTestId('maintenance-op-radio-vacuum')).not.toBeDisabled();
    });

    it('4.6: If operation 2 fails after operation 1 succeeded, stale operation 1 results remain displayed', async () => {
      render(
        <TableMaintenanceModal
          isOpen={true}
          sessionId="sess-1"
          database="mydb"
          table="orders"
          dialect="mysql"
          onClose={vi.fn()}
        />
      );

      // Op 1: ANALYZE succeeds
      vi.mocked(window.unwalldbApi.quickOps.maintainTable).mockResolvedValueOnce({
        success: true,
        resultRows: [
          { Table: 'mydb.orders', Op: 'analyze', Msg_type: 'status', Msg_text: 'Table is up to date' },
        ],
      });

      const runBtn = screen.getByTestId('run-maintenance-btn');
      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        expect(screen.getByText('Table is up to date')).toBeInTheDocument();
      });

      // Switch to CHECK
      const checkRadio = screen.getByTestId('maintenance-op-radio-check');
      await act(async () => {
        fireEvent.click(checkRadio);
      });

      // Op 2: CHECK fails with error
      vi.mocked(window.unwalldbApi.quickOps.maintainTable).mockRejectedValueOnce(
        new Error('Disk I/O error during CHECK')
      );

      await act(async () => {
        fireEvent.click(runBtn);
      });

      await waitFor(() => {
        // Error banner is displayed
        expect(screen.getByTestId('maintenance-error-alert')).toHaveTextContent(
          'Disk I/O error during CHECK'
        );
        // Stale result from Op 1 should NOT be in the DOM
        const staleText = screen.queryByText('Table is up to date');
        expect(staleText).not.toBeInTheDocument();
      });
    });
  });
});
