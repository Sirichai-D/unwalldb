import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { DropDatabaseDialog } from '../../src/renderer/components/dialogs/DropDatabaseDialog/DropDatabaseDialog';

describe('Unit: DropDatabaseDialog UI Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. requires exact case-sensitive double-confirmation name before enabling Drop button', async () => {
    render(
      <DropDatabaseDialog
        isOpen={true}
        databaseName="production_core"
        onClose={vi.fn()}
      />
    );

    const executeBtn = screen.getByTestId('drop-db-execute-btn');
    const confirmInput = screen.getByTestId('drop-db-confirm-input');

    // Initially disabled
    expect(executeBtn).toBeDisabled();

    // Mismatched casing: "Production_Core"
    await act(async () => {
      fireEvent.change(confirmInput, { target: { value: 'Production_Core' } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('drop-db-mismatch-msg')).toBeInTheDocument();
      expect(executeBtn).toBeDisabled();
    });

    // Exact match: "production_core"
    await act(async () => {
      fireEvent.change(confirmInput, { target: { value: 'production_core' } });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('drop-db-mismatch-msg')).toBeNull();
      expect(executeBtn).not.toBeDisabled();
    });
  });

  it('2. displays critical risk banner for production environment', () => {
    const { rerender } = render(
      <DropDatabaseDialog
        isOpen={true}
        databaseName="prod_db"
        environment="production"
        onClose={vi.fn()}
      />
    );

    const banner = screen.getByTestId('drop-db-env-banner');
    expect(banner).toHaveClass('critical-prod');
    expect(banner).toHaveTextContent('CRITICAL WARNING: You are attempting to drop a database in PRODUCTION environment!');

    // Staging environment
    rerender(
      <DropDatabaseDialog
        isOpen={true}
        databaseName="staging_db"
        environment="staging"
        onClose={vi.fn()}
      />
    );

    const stagingBanner = screen.getByTestId('drop-db-env-banner');
    expect(stagingBanner).toHaveClass('warning-staging');
    expect(stagingBanner).toHaveTextContent('WARNING: STAGING ENVIRONMENT');
  });

  it('3. detects open workspace tabs matching target database and warns user', () => {
    const initialTabs = [
      {
        id: 'tab-1',
        title: 'Users Query',
        type: 'query' as const,
        database: 'target_orders_db',
        environment: 'dev' as const,
      },
      {
        id: 'tab-2',
        title: 'Payments Query',
        type: 'query' as const,
        database: 'other_db',
        environment: 'dev' as const,
      },
    ];

    render(
      <WorkspaceProvider initialTabs={initialTabs}>
        <DropDatabaseDialog
          isOpen={true}
          databaseName="target_orders_db"
          onClose={vi.fn()}
        />
      </WorkspaceProvider>
    );

    const tabsWarning = screen.getByTestId('drop-db-active-tabs-warning');
    expect(tabsWarning).toBeInTheDocument();
    expect(tabsWarning).toHaveTextContent('1 open tab(s) belong to this database');
    expect(tabsWarning).toHaveTextContent('Users Query');
    expect(screen.getByTestId('drop-db-close-tabs-checkbox')).toBeInTheDocument();
  });

  it('4. displays actionable error recovery alert when drop is blocked (PostgreSQL 55006)', async () => {
    // Mock unwalldbApi.database.dropDatabase to return error 55006
    (window as any).unwalldbApi = {
      database: {
        dropDatabase: vi.fn().mockResolvedValue({
          success: false,
          errorCode: '55006',
          error: 'database "analytics_db" is being accessed by other users',
        }),
      },
    };

    render(
      <DropDatabaseDialog
        isOpen={true}
        databaseName="analytics_db"
        sessionId="sess-1"
        onClose={vi.fn()}
      />
    );

    const confirmInput = screen.getByTestId('drop-db-confirm-input');
    await act(async () => {
      fireEvent.change(confirmInput, { target: { value: 'analytics_db' } });
    });

    const executeBtn = screen.getByTestId('drop-db-execute-btn');
    await act(async () => {
      fireEvent.click(executeBtn);
    });

    await waitFor(() => {
      const errorAlert = screen.getByTestId('drop-db-error-alert');
      expect(errorAlert).toBeInTheDocument();
      expect(errorAlert).toHaveTextContent("PostgreSQL error 55006: Database is being accessed by other sessions. Enable 'Force Drop'");
    });
  });

  it('5. invokes onClose on cancel button click and close button click', () => {
    const onCloseMock = vi.fn();
    render(
      <DropDatabaseDialog
        isOpen={true}
        databaseName="sample_db"
        onClose={onCloseMock}
      />
    );

    fireEvent.click(screen.getByTestId('drop-db-cancel-btn'));
    expect(onCloseMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('drop-db-close-btn'));
    expect(onCloseMock).toHaveBeenCalledTimes(2);
  });
});
