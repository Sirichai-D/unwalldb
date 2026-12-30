import React, { useEffect, useState } from 'react';
import type { DatabaseDialect } from '@shared/types/connection';
import type { TableColumnDefinition } from '@shared/types/designer';
import { toEditText } from '../grid/DataCell';

const SAMPLE_ROWS = 5;

export interface ImportSamplePreviewProps {
  sessionId: string;
  database: string;
  dialect: DatabaseDialect;
  /** The table to compare with; '' until one is chosen and its columns are loaded */
  table: string;
  targetColumns: TableColumnDefinition[];
  /** Table column -> file column */
  sourceFor: Record<string, string>;
  sourceFields: string[];
  sampleRows: Record<string, any>[];
  /** Read the table's row again when this changes */
  refreshKey?: unknown;
  /** Stops a read that is running and starts no new one: the import needs the connection */
  paused?: boolean;
}

interface TableRow {
  key: string;
  row?: Record<string, any>;
  /** What the rows were ordered by; differs from the request where SQLite has no rowid */
  orderedBy?: string[];
  error?: string;
}

const show = (value: unknown, type: string): string => {
  if (value === null || value === undefined) return 'NULL';
  if (value instanceof Uint8Array) return '(binary)';
  return toEditText(value, type);
};

/** The first rows of the file, under one row of the table they go into so the two can be compared */
export const ImportSamplePreview: React.FC<ImportSamplePreviewProps> = ({
  sessionId,
  database,
  dialect,
  table,
  targetColumns,
  sourceFor,
  sourceFields,
  sampleRows,
  refreshKey,
  paused,
}) => {
  // '' picks the row by the table's own order, else by the highest value of this column
  const [orderColumn, setOrderColumn] = useState('');
  const [found, setFound] = useState<TableRow | null>(null);

  useEffect(() => setOrderColumn(''), [table]);

  const chosen = targetColumns.some((c) => c.name === orderColumn) ? orderColumn : '';
  const primaryKey = targetColumns.filter((c) => c.primaryKey).map((c) => c.name);
  const automatic = dialect === 'mongodb' ? ['_id'] : primaryKey;
  const requestKey = JSON.stringify([sessionId, database, table, chosen, automatic]);
  const canRead = table !== '' && targetColumns.length > 0 && Boolean(window.unwalldbApi?.table?.queryTableData);

  useEffect(() => {
    if (!canRead || paused) return;
    let cancelled = false;
    let running = '';
    const read = async (columns: string[]) => {
      if (cancelled) return { orderedBy: columns };
      running = `import-preview-${crypto.randomUUID()}`;
      const res = await window.unwalldbApi.table.queryTableData({
        queryId: running,
        sessionId,
        database,
        table,
        limit: 1,
        skipCount: true,
        orderBy: columns.map((column) => ({ column, direction: 'DESC' as const })),
        // PostgreSQL sorts NULL above every value
        filters: chosen && dialect !== 'mongodb' ? [{ column: chosen, operator: 'IS NOT NULL' }] : undefined,
      });
      return { row: res.rows[0], orderedBy: columns };
    };
    const load = async () => {
      if (chosen) return read([chosen]);
      // A SQLite view or WITHOUT ROWID table has no rowid
      if (dialect === 'sqlite') return read(['rowid']).catch(() => read(automatic));
      return read(automatic);
    };
    load().then(
      (result) => {
        running = '';
        if (!cancelled) setFound({ key: requestKey, ...result });
      },
      (err: any) => !cancelled && setFound({ key: requestKey, error: err?.message || String(err) })
    );
    return () => {
      cancelled = true;
      if (running) void window.unwalldbApi.query?.cancel(running);
    };
  }, [requestKey, refreshKey, canRead, paused]);

  const current = found?.key === requestKey ? found : null;
  const byKey = (columns: string[]) =>
    columns.length > 0 ? `Highest ${columns.join(' + ')}` : 'Any one row (no primary key)';
  // Until the read answers, SQLite is expected to have its row number
  const automaticLabel =
    dialect !== 'sqlite'
      ? byKey(automatic)
      : !chosen && current?.orderedBy && current.orderedBy[0] !== 'rowid'
        ? byKey(current.orderedBy)
        : 'Last saved';
  // Next to the table's row the preview lists every column of the table; the file's own
  // columns are listed while there is no table, or nothing is matched yet
  const sourceOf = (name: string) => (sourceFields.includes(sourceFor[name]) ? sourceFor[name] : undefined);
  const byTable = canRead && targetColumns.some((c) => sourceOf(c.name) !== undefined);
  const columns: { name: string; field?: string; column?: TableColumnDefinition }[] = byTable
    ? targetColumns.map((c) => ({ name: c.name, field: sourceOf(c.name), column: c }))
    : sourceFields.map((f) => ({ name: f, field: f }));

  return (
    <>
      {canRead && (
        <label className="wiz-sample-order">
          Compare with the table row:
          <select
            className="wiz-select"
            data-testid="imp-wiz-sample-order"
            value={chosen}
            onChange={(e) => setOrderColumn(e.target.value)}
          >
            <option value="">{automaticLabel}</option>
            {targetColumns.map((c) => (
              <option key={c.name} value={c.name}>
                Highest {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="wiz-mapping-wrapper" style={{ overflowX: 'auto' }} data-testid="imp-wiz-sample-rows">
        <table className="wiz-mapping-table wiz-sample-table">
          <thead>
            <tr>
              {canRead && <th className="wiz-sample-label" />}
              {columns.map(({ name, field }) => (
                <th key={name}>
                  {name}
                  {field !== undefined && field !== name && <div className="wiz-hint">← {field}</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {canRead && (
              <tr className="wiz-sample-db-row" data-testid="imp-wiz-sample-db-row">
                <th className="wiz-sample-label" scope="row">
                  DB
                </th>
                {current?.row ? (
                  columns.map(({ name, column }) => {
                    const text = column ? show(current.row![name], column.type) : '';
                    return (
                      <td key={name} title={text || undefined}>
                        {text || <span className="wiz-hint">—</span>}
                      </td>
                    );
                  })
                ) : (
                  <td colSpan={columns.length} className="wiz-hint">
                    {!current
                      ? 'Reading the table…'
                      : current.error
                        ? `Could not read a row from the table: ${current.error}`
                        : chosen
                          ? `No row has a value in ${chosen}.`
                          : 'The table has no rows yet.'}
                  </td>
                )}
              </tr>
            )}
            {sampleRows.slice(0, SAMPLE_ROWS).map((row, i) => (
              <tr key={i}>
                {canRead && (
                  <th className="wiz-sample-label" scope="row">
                    Add {i + 1}
                  </th>
                )}
                {columns.map(({ name, field }) => {
                  if (field === undefined) {
                    return (
                      <td key={name}>
                        <span className="wiz-hint">—</span>
                      </td>
                    );
                  }
                  const text = row[field] === null || row[field] === undefined ? 'NULL' : String(row[field]);
                  return (
                    <td key={name} title={text}>
                      {text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};
