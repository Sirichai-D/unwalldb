import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { CreateDatabaseDialog } from '../../src/renderer/components/dialogs/CreateDatabaseDialog/CreateDatabaseDialog';

describe('Unit: CreateDatabaseDialog UI Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. renders dialog when isOpen is true and returns null when isOpen is false', () => {
    const { rerender } = render(
      <CreateDatabaseDialog isOpen={false} onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('create-db-dialog')).toBeNull();

    rerender(<CreateDatabaseDialog isOpen={true} onClose={vi.fn()} />);
    expect(screen.getByTestId('create-db-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('create-db-dialog-title')).toBeInTheDocument();
  });

  it('2. changes charset to tis620 and updates collation to tis620_thai_ci dynamically in MySQL options', async () => {
    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="mysql"
      />
    );

    const charsetSelect = screen.getByTestId('mysql-charset-select') as HTMLSelectElement;
    const collationSelect = screen.getByTestId('mysql-collation-select') as HTMLSelectElement;

    // Default charset is utf8mb4 with utf8mb4_0900_ai_ci
    expect(charsetSelect.value).toBe('utf8mb4');
    expect(collationSelect.value).toBe('utf8mb4_0900_ai_ci');

    // Switch to tis620
    await act(async () => {
      fireEvent.change(charsetSelect, { target: { value: 'tis620' } });
    });

    await waitFor(() => {
      expect(charsetSelect.value).toBe('tis620');
      expect(collationSelect.value).toBe('tis620_thai_ci');
    });
  });

  it('3. flags validation error and disables execute button when database name contains illegal characters', async () => {
    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="mysql"
      />
    );

    const nameInput = screen.getByTestId('mysql-db-name-input');
    const executeBtn = screen.getByTestId('create-db-execute-btn');

    // Initially execute button is disabled because name is empty
    expect(executeBtn).toBeDisabled();

    // Type illegal SQL injection attack name
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'bad_db; DROP TABLE users;--' } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('mysql-validation-error')).toBeInTheDocument();
      expect(executeBtn).toBeDisabled();
    });

    // Type valid name
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'valid_db' } });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('mysql-validation-error')).toBeNull();
      expect(executeBtn).not.toBeDisabled();
    });
  });

  it('4. displays real-time DDL preview with PostgreSQL double-quoted identifiers and WITH clauses', async () => {
    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="postgres"
      />
    );

    const nameInput = screen.getByTestId('pg-db-name-input');
    const ownerInput = screen.getByTestId('pg-owner-input');
    const connLimitInput = screen.getByTestId('pg-connection-limit-input');

    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'analytics_cube' } });
      fireEvent.change(ownerInput, { target: { value: 'cfo_role' } });
      fireEvent.change(connLimitInput, { target: { value: '25' } });
    });

    await waitFor(() => {
      const codePreview = screen.getByTestId('ddl-preview-code');
      expect(codePreview).toHaveTextContent('CREATE DATABASE "analytics_cube"');
      expect(codePreview).toHaveTextContent("OWNER = 'cfo_role'");
      expect(codePreview).toHaveTextContent('CONNECTION LIMIT = 25');
    });
  });

  it('5. toggles between Create New and Attach Database modes in SQLite options', async () => {
    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="sqlite"
      />
    );

    // Initial mode is Create New
    expect(screen.getByTestId('sqlite-mode-new')).toHaveClass('active');
    expect(screen.getByTestId('sqlite-page-size-select')).toBeInTheDocument();
    expect(screen.getByTestId('sqlite-journal-mode-select')).toBeInTheDocument();

    // Switch to Attach Mode
    await act(async () => {
      fireEvent.click(screen.getByTestId('sqlite-mode-attach'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('sqlite-mode-attach')).toHaveClass('active');
      expect(screen.queryByTestId('sqlite-page-size-select')).toBeNull();
      expect(screen.getByTestId('sqlite-attach-alias-input')).toBeInTheDocument();
    });
  });

  it('6. rejects reserved MongoDB database name "admin" and disables execute button', async () => {
    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="mongodb"
      />
    );

    const nameInput = screen.getByTestId('mongo-db-name-input');
    const executeBtn = screen.getByTestId('create-db-execute-btn');

    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'admin' } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('mongo-validation-error')).toBeInTheDocument();
      expect(screen.getByTestId('mongo-validation-error')).toHaveTextContent(
        "'admin' is a reserved MongoDB database name."
      );
      expect(executeBtn).toBeDisabled();
    });
  });

  it('7. copies DDL to clipboard and updates button status to Copied!', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText: writeTextMock },
    });

    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="mysql"
      />
    );

    const nameInput = screen.getByTestId('mysql-db-name-input');
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'clipboard_test_db' } });
    });

    const copyBtn = screen.getByTestId('ddl-copy-btn');
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeTextMock).toHaveBeenCalledWith('CREATE DATABASE `clipboard_test_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;');
    expect(copyBtn).toHaveTextContent('✓ Copied!');
  });

  it('8. triggers DDL export download on Export .sql click', async () => {
    // Mock URL.createObjectURL and URL.revokeObjectURL
    const createObjectURLMock = vi.fn().mockReturnValue('blob:mock-url');
    const revokeObjectURLMock = vi.fn();
    window.URL.createObjectURL = createObjectURLMock;
    window.URL.revokeObjectURL = revokeObjectURLMock;

    render(
      <CreateDatabaseDialog
        isOpen={true}
        onClose={vi.fn()}
        defaultDialect="mysql"
      />
    );

    const nameInput = screen.getByTestId('mysql-db-name-input');
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'exported_db' } });
    });

    const exportBtn = screen.getByTestId('ddl-export-btn');
    await act(async () => {
      fireEvent.click(exportBtn);
    });

    expect(createObjectURLMock).toHaveBeenCalled();
  });

  it('9. invokes onClose when cancel button or close button is clicked', () => {
    const onCloseMock = vi.fn();
    render(<CreateDatabaseDialog isOpen={true} onClose={onCloseMock} />);

    fireEvent.click(screen.getByTestId('create-db-cancel-btn'));
    expect(onCloseMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('create-db-close-btn'));
    expect(onCloseMock).toHaveBeenCalledTimes(2);
  });
});
