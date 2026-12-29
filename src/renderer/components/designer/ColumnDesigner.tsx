import React from 'react';
import { Plus, Trash2, ArrowUp, ArrowDown } from 'lucide-react';
import type { TableColumnDefinition } from '../../../shared/types/designer';
import type { DatabaseDialect } from '../../../shared/types/connection';

export interface ColumnDesignerProps {
  columns: TableColumnDefinition[];
  onChange: (columns: TableColumnDefinition[]) => void;
  dialect: DatabaseDialect;
}

/** Types that take a length, precision or fractional-seconds value in parentheses */
const SIZED_TYPE = /^(VAR)?CHAR|^(VAR)?BINARY|^DECIMAL|^NUMERIC|^BIT|^DATETIME|^TIMESTAMP|^TIME\b|^TIMETZ|^FLOAT|^DOUBLE$|^INTERVAL/;

const COMMON_TYPES: Record<DatabaseDialect, string[]> = {
  mysql: [
    'INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'MEDIUMINT', 'DECIMAL', 'DOUBLE', 'FLOAT', 'BIT',
    'VARCHAR', 'CHAR', 'TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT',
    'DATE', 'DATETIME', 'TIMESTAMP', 'TIME', 'YEAR',
    'JSON', 'BLOB', 'TINYBLOB', 'MEDIUMBLOB', 'LONGBLOB', 'BINARY', 'VARBINARY',
  ],
  postgres: [
    'INTEGER', 'BIGINT', 'SMALLINT', 'SERIAL', 'BIGSERIAL', 'NUMERIC', 'REAL', 'DOUBLE PRECISION', 'BOOLEAN',
    'VARCHAR', 'CHAR', 'TEXT',
    'DATE', 'TIMESTAMP', 'TIMESTAMPTZ', 'TIME', 'INTERVAL',
    'JSON', 'JSONB', 'UUID', 'BYTEA', 'INET',
  ],
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC'],
  mongodb: ['STRING', 'INTEGER', 'DOUBLE', 'BOOLEAN', 'DATETIME', 'OBJECTID', 'OBJECT', 'ARRAY'],
};

export const ColumnDesigner: React.FC<ColumnDesignerProps> = ({ columns, onChange, dialect }) => {
  const typeOptions = COMMON_TYPES[dialect] || COMMON_TYPES.sqlite;

  // upper case only to match a listed type: quoted names are case-sensitive
  const shownType = (type: string) => (typeOptions.includes(type.toUpperCase()) ? type.toUpperCase() : type);

  const handleUpdate = (index: number, updates: Partial<TableColumnDefinition>) => {
    const next = [...columns];
    const updated = { ...next[index], ...updates };

    // If PK is checked, ensure notNull is true
    if (updates.primaryKey) {
      updated.notNull = true;
    }

    next[index] = updated;
    onChange(next);
  };

  const handleAdd = () => {
    const defaultType = dialect === 'sqlite' ? 'TEXT' : 'VARCHAR';
    const nextCol: TableColumnDefinition = {
      name: `col_${columns.length + 1}`,
      type: defaultType,
      length: defaultType === 'VARCHAR' ? 255 : undefined,
      notNull: false,
      primaryKey: false,
      autoIncrement: false,
      defaultValue: null,
      comment: '',
    };
    onChange([...columns, nextCol]);
  };

  const handleDelete = (index: number) => {
    const next = columns.filter((_, i) => i !== index);
    onChange(next);
  };

  const handleMove = (index: number, direction: 'up' | 'down') => {
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === columns.length - 1) return;

    const targetIdx = direction === 'up' ? index - 1 : index + 1;
    const next = [...columns];
    const temp = next[index];
    next[index] = next[targetIdx];
    next[targetIdx] = temp;
    onChange(next);
  };

  return (
    <div className="designer-panel" data-testid="column-designer">
      <div className="designer-toolbar">
        <button
          type="button"
          className="designer-btn designer-btn-primary"
          onClick={handleAdd}
          data-testid="add-column-btn"
        >
          <Plus size={14} /> Add Column
        </button>
        <span style={{ fontSize: '11px', color: 'var(--text-secondary, #888)' }}>
          {columns.length} columns defined
        </span>
      </div>

      <div className="designer-grid-wrapper">
        <table className="designer-grid">
          <thead>
            <tr>
              <th style={{ width: '36px', textAlign: 'center' }}>#</th>
              <th>Name</th>
              <th>Type</th>
              <th style={{ width: '70px' }}>Length</th>
              <th style={{ width: '60px' }}>Dec</th>
              <th style={{ width: '60px', textAlign: 'center' }}>Not Null</th>
              <th style={{ width: '45px', textAlign: 'center' }}>PK</th>
              <th style={{ width: '60px', textAlign: 'center' }}>AutoInc</th>
              <th>Default</th>
              <th>Comment</th>
              <th style={{ width: '75px', textAlign: 'center' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {columns.map((col, index) => (
              <tr key={index} data-testid={`col-row-${index}`}>
                <td style={{ textAlign: 'center', color: '#888' }}>{index + 1}</td>
                <td>
                  <input
                    type="text"
                    className="designer-cell-input"
                    value={col.name}
                    placeholder="column_name"
                    data-testid={`col-name-${index}`}
                    onChange={(e) => handleUpdate(index, { name: e.target.value })}
                  />
                </td>
                <td>
                  <select
                    className="designer-cell-select"
                    value={shownType(col.type)}
                    data-testid={`col-type-${index}`}
                    onChange={(e) =>
                      handleUpdate(index, {
                        type: e.target.value,
                        // a length left over from the previous type would make e.g. DATE(255)
                        ...(SIZED_TYPE.test(e.target.value) ? {} : { length: undefined, decimals: undefined }),
                      })
                    }
                  >
                    {/* A type outside the list is still shown as itself, never as the first option */}
                    {(typeOptions.includes(shownType(col.type))
                      ? typeOptions
                      : [shownType(col.type), ...typeOptions]
                    ).map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="text"
                    className="designer-cell-input"
                    value={col.length !== undefined && col.length !== null ? String(col.length) : ''}
                    placeholder="len"
                    data-testid={`col-length-${index}`}
                    onChange={(e) => {
                      const val = e.target.value;
                      handleUpdate(index, { length: val === '' ? undefined : isNaN(Number(val)) ? val : Number(val) });
                    }}
                  />
                </td>
                <td>
                  <input
                    type="number"
                    className="designer-cell-input"
                    value={col.decimals !== undefined && col.decimals !== null ? col.decimals : ''}
                    placeholder="dec"
                    data-testid={`col-dec-${index}`}
                    onChange={(e) => {
                      const val = e.target.value;
                      handleUpdate(index, { decimals: val === '' ? undefined : Number(val) });
                    }}
                  />
                </td>
                <td style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    className="designer-checkbox"
                    checked={col.notNull}
                    data-testid={`col-notnull-${index}`}
                    onChange={(e) => handleUpdate(index, { notNull: e.target.checked })}
                  />
                </td>
                <td style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    className="designer-checkbox"
                    checked={col.primaryKey}
                    data-testid={`col-pk-${index}`}
                    onChange={(e) => handleUpdate(index, { primaryKey: e.target.checked })}
                  />
                </td>
                <td style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    className="designer-checkbox"
                    checked={Boolean(col.autoIncrement)}
                    data-testid={`col-autoinc-${index}`}
                    onChange={(e) => handleUpdate(index, { autoIncrement: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="text"
                    className="designer-cell-input"
                    value={col.defaultValue ?? ''}
                    placeholder="default"
                    data-testid={`col-default-${index}`}
                    onChange={(e) =>
                      handleUpdate(index, { defaultValue: e.target.value || null, defaultIsExpression: undefined })
                    }
                  />
                </td>
                <td>
                  <input
                    type="text"
                    className="designer-cell-input"
                    value={col.comment ?? ''}
                    placeholder="comment"
                    data-testid={`col-comment-${index}`}
                    onChange={(e) => handleUpdate(index, { comment: e.target.value })}
                  />
                </td>
                <td style={{ textAlign: 'center' }}>
                  <button
                    type="button"
                    className="designer-icon-btn"
                    title="Move Up"
                    disabled={index === 0}
                    onClick={() => handleMove(index, 'up')}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="designer-icon-btn"
                    title="Move Down"
                    disabled={index === columns.length - 1}
                    onClick={() => handleMove(index, 'down')}
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="designer-icon-btn"
                    title="Delete Column"
                    data-testid={`col-delete-${index}`}
                    onClick={() => handleDelete(index)}
                  >
                    <Trash2 size={12} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
