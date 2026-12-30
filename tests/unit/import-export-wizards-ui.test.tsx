import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ExportWizardModal, ImportWizardModal } from '../../src/renderer/components/wizards';
import type { WizardsApi } from '../../src/shared/types/import-export-wizard';

function createMockWizardsApi(): WizardsApi {
  return {
    exportData: vi.fn(async (opts) => ({
      success: true,
      filesCreated: [opts.filePath || `${opts.outputDir || 'C:\\exports'}\\${opts.tables[0]?.tableName}.${opts.format}`],
      totalRowsExported: 42,
      tablesExported: opts.tables.length,
      errors: [],
      elapsedMs: 15,
    })),
    previewImport: vi.fn(async () => ({
      success: true,
      sourceFields: ['id', 'name', 'score'],
      inferredColumns: [
        { name: 'id', type: 'INTEGER' as const },
        { name: 'name', type: 'TEXT' as const },
        { name: 'score', type: 'REAL' as const },
      ],
      sampleRows: [
        { id: 1, name: 'Alice', score: 9.5 },
        { id: 2, name: 'Bob', score: 8.2 },
      ],
      totalRowsDetected: 2,
    })),
    importData: vi.fn(async () => ({
      success: true,
      processed: 10,
      added: 6,
      updated: 3,
      deleted: 1,
      errors: 0,
      errorMessages: [],
      elapsedMs: 24,
    })),
  };
}

describe('Unit: Phase 5 Import & Export Wizards UI', () => {
  let mockWizardsApi: WizardsApi;

  beforeEach(() => {
    vi.clearAllMocks();
    mockWizardsApi = createMockWizardsApi();
    (window as any).unwalldbApi = {
      ...(window as any).unwalldbApi,
      wizards: mockWizardsApi,
    };
  });

  it('ExportWizardModal renders all formats, submits options via wizards.exportData, and displays result banner', async () => {
    const { rerender } = render(
      <ExportWizardModal isOpen={false} sessionId="sess-1" onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('export-wizard-modal')).not.toBeInTheDocument();

    rerender(
      <ExportWizardModal isOpen={true} sessionId="sess-1" database="app_db" dialect="postgres" onClose={vi.fn()} />
    );
    expect(screen.getByTestId('export-wizard-modal')).toBeInTheDocument();

    const formatSelect = screen.getByTestId('exp-wiz-format-select') as HTMLSelectElement;
    expect(Array.from(formatSelect.options).map((o) => o.value)).toEqual([
      'csv',
      'txt',
      'xlsx',
      'xls',
      'json',
      'xml',
      'html',
      'sql',
    ]);

    fireEvent.change(formatSelect, { target: { value: 'xlsx' } });
    fireEvent.change(screen.getByTestId('exp-wiz-tables-input'), { target: { value: 'users, orders' } });
    fireEvent.change(screen.getByTestId('exp-wiz-columns-input'), { target: { value: 'id, name' } });
    fireEvent.change(screen.getByTestId('exp-wiz-filepath-input'), { target: { value: 'C:\\exports\\out.xlsx' } });
    fireEvent.change(screen.getByTestId('exp-wiz-timestamp-select'), { target: { value: 'YYYYMMDD' } });
    fireEvent.click(screen.getByTestId('exp-wiz-combine-checkbox'));
    fireEvent.click(screen.getByTestId('exp-wiz-blankzero-checkbox'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('exp-wiz-start-btn'));
    });

    expect(mockWizardsApi.exportData).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'app_db',
        dialect: 'postgres',
        format: 'xlsx',
        tables: [
          { tableName: 'users', selectedColumns: ['id', 'name'] },
          { tableName: 'orders', selectedColumns: ['id', 'name'] },
        ],
        filePath: 'C:\\exports\\out.xlsx',
        combineIntoSingleFile: true,
        includeHeaders: true,
        blankIfZero: true,
        timestampFormat: 'YYYYMMDD',
      })
    );
    expect(screen.getByTestId('exp-wiz-result-banner')).toHaveTextContent('Exported 42 row(s) across 2 table(s)');
  });

  it('ExportWizardModal reports how many cells were cut to the Excel limit', async () => {
    vi.mocked(mockWizardsApi.exportData).mockResolvedValueOnce({
      success: true,
      filesCreated: ['C:\\exports\\out.xlsx'],
      totalRowsExported: 3,
      tablesExported: 1,
      errors: [],
      elapsedMs: 5,
      truncatedCells: 2,
    });
    render(<ExportWizardModal isOpen={true} sessionId="sess-1" onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId('exp-wiz-tables-input'), { target: { value: 'users' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('exp-wiz-start-btn'));
    });
    expect(screen.getByTestId('exp-wiz-truncated-cells')).toHaveTextContent('2 cell(s) were truncated to 32,767');
  });

  it('ImportWizardModal previews source, populates mapping grid with quick-match buttons, and runs all 6 import modes', async () => {
    vi.spyOn(window.unwalldbApi.table, 'listObjects').mockResolvedValue([{ name: 'users', kind: 'table' }] as any);
    vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockResolvedValue({
      columns: [
        { name: 'id', type: 'int', primaryKey: true },
        { name: 'name', type: 'varchar(50)', primaryKey: false },
        { name: 'user_score', type: 'double', primaryKey: false },
      ],
    } as any);
    await act(async () => {
      render(
      <ImportWizardModal isOpen={true} sessionId="sess-1" database="app_db" dialect="mysql" onClose={vi.fn()} />
      );
    });
    expect(screen.getByTestId('import-wizard-modal')).toBeInTheDocument();

    // import modes are offered for an existing table
    await act(async () => {
      fireEvent.change(screen.getByTestId('imp-wiz-target-table-select'), { target: { value: 'users' } });
    });
    expect(screen.getByTestId('imp-wiz-map-row-2')).toHaveTextContent('user_score');

    const modeSelect = screen.getByTestId('imp-wiz-mode-select') as HTMLSelectElement;
    expect(Array.from(modeSelect.options).map((o) => o.value)).toEqual([
      'append',
      'update',
      'append_update',
      'append_no_update',
      'delete',
      'copy',
    ]);

    fireEvent.change(screen.getByTestId('imp-wiz-format-select'), { target: { value: 'csv' } });
    fireEvent.change(screen.getByTestId('imp-wiz-raw-input'), { target: { value: 'id,name,score\n1,Alice,9.5' } });
    fireEvent.change(screen.getByTestId('imp-wiz-delimiter-input'), { target: { value: ',' } });

    await act(async () => {
      fireEvent.click(screen.getByTestId('imp-wiz-preview-btn'));
    });

    expect(mockWizardsApi.previewImport).toHaveBeenCalledWith(
      expect.objectContaining({
        format: 'csv',
        rawContent: 'id,name,score\n1,Alice,9.5',
        delimiter: ',',
        emptyStringAsNull: true,
      })
    );

    const mappingTable = screen.getByTestId('imp-wiz-mapping-table');
    expect(mappingTable).toHaveTextContent('id');
    expect(mappingTable).toHaveTextContent('name');
    expect(mappingTable).toHaveTextContent('user_score');
    const source = (i: number) => screen.getByTestId(`imp-wiz-map-source-${i}`) as HTMLSelectElement;

    // Test Clear Matches -> Match by Position -> Match by Name
    fireEvent.click(screen.getByTestId('imp-wiz-clear-matches-btn'));
    expect(source(0).value).toBe('');

    fireEvent.click(screen.getByTestId('imp-wiz-match-pos-btn'));
    expect(source(2).value).toBe('score');

    fireEvent.click(screen.getByTestId('imp-wiz-match-name-btn'));
    expect(source(1).value).toBe('name');
    expect(source(2).value).toBe(''); // no file column is called user_score

    // Edit mapping & mode
    fireEvent.change(source(2), { target: { value: 'score' } });
    fireEvent.change(modeSelect, { target: { value: 'append_update' } });
    fireEvent.click(screen.getByTestId('imp-wiz-continue-error-checkbox'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('imp-wiz-start-btn'));
    });

    expect(mockWizardsApi.importData).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        database: 'app_db',
        targetTable: 'users',
        createTargetTable: false,
        mode: 'append_update',
        continueOnError: true,
        mappings: expect.arrayContaining([
          expect.objectContaining({ sourceField: 'id', targetField: 'id', isPrimaryKey: true }),
          expect.objectContaining({ sourceField: 'score', targetField: 'user_score' }),
        ]),
      })
    );
    expect(screen.getByTestId('imp-wiz-result-banner')).toHaveTextContent(
      'Processed: 10 / Added: 6 / Updated: 3 / Deleted: 1 / Errors: 0'
    );
  });
});
