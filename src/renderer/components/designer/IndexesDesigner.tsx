import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { TableIndexDefinition } from '../../../shared/types/designer';

export interface IndexesDesignerProps {
  indexes: TableIndexDefinition[];
  onChange: (indexes: TableIndexDefinition[]) => void;
  availableColumns: string[];
}

/** The comma-separated list, leaving alone the commas inside an expression's parentheses or quotes */
function splitColumns(text: string): string[] {
  const parts = [''];
  let depth = 0;
  let quote = '';
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth <= 0) {
      parts.push('');
      continue;
    }
    parts[parts.length - 1] += ch;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

export const IndexesDesigner: React.FC<IndexesDesignerProps> = ({ indexes, onChange, availableColumns }) => {
  const handleUpdate = (index: number, updates: Partial<TableIndexDefinition>) => {
    const next = [...indexes];
    next[index] = { ...next[index], ...updates };
    onChange(next);
  };

  const handleAdd = () => {
    const defaultCol = availableColumns[0] || 'id';
    const nextIdx: TableIndexDefinition = {
      name: `idx_col_${indexes.length + 1}`,
      type: 'NORMAL',
      columns: [{ name: defaultCol, order: 'ASC' }],
      method: 'BTREE',
      comment: '',
    };
    onChange([...indexes, nextIdx]);
  };

  const handleDelete = (index: number) => {
    const next = indexes.filter((_, i) => i !== index);
    onChange(next);
  };

  return (
    <div className="designer-panel" data-testid="indexes-designer">
      <div className="designer-toolbar">
        <button
          type="button"
          className="designer-btn designer-btn-primary"
          onClick={handleAdd}
          data-testid="add-index-btn"
        >
          <Plus size={14} /> Add Index
        </button>
        <span style={{ fontSize: '11px', color: 'var(--text-secondary, #888)' }}>
          {indexes.length} indexes defined
        </span>
      </div>

      <div className="designer-grid-wrapper">
        <table className="designer-grid">
          <thead>
            <tr>
              <th style={{ width: '36px', textAlign: 'center' }}>#</th>
              <th>Index Name</th>
              <th style={{ width: '120px' }}>Type</th>
              <th>Columns (comma-separated)</th>
              <th style={{ width: '100px' }}>Method</th>
              <th>Comment</th>
              <th style={{ width: '60px', textAlign: 'center' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {indexes.map((idx, index) => {
              const colsString = idx.columns.map((c) => c.name).join(', ');
              return (
                <tr key={index} data-testid={`idx-row-${index}`}>
                  <td style={{ textAlign: 'center', color: '#888' }}>{index + 1}</td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={idx.name}
                      placeholder="idx_name"
                      data-testid={`idx-name-${index}`}
                      onChange={(e) => handleUpdate(index, { name: e.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      className="designer-cell-select"
                      value={idx.type}
                      data-testid={`idx-type-${index}`}
                      onChange={(e) => handleUpdate(index, { type: e.target.value as any })}
                    >
                      <option value="NORMAL">NORMAL</option>
                      <option value="UNIQUE">UNIQUE</option>
                      <option value="FULLTEXT">FULLTEXT</option>
                      <option value="SPATIAL">SPATIAL</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={colsString}
                      placeholder="col1, col2"
                      data-testid={`idx-cols-${index}`}
                      onChange={(e) => {
                        // a column already there keeps its prefix, direction and the rest
                        const parsed = splitColumns(e.target.value).map(
                          (name) => idx.columns.find((c) => c.name === name) ?? { name, order: 'ASC' as const }
                        );
                        handleUpdate(index, { columns: parsed });
                      }}
                    />
                  </td>
                  <td>
                    <select
                      className="designer-cell-select"
                      value={idx.method || 'BTREE'}
                      onChange={(e) => handleUpdate(index, { method: e.target.value as any })}
                    >
                      <option value="BTREE">BTREE</option>
                      <option value="HASH">HASH</option>
                      <option value="GIN">GIN</option>
                      <option value="GIST">GIST</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={idx.comment || ''}
                      placeholder="comment"
                      onChange={(e) => handleUpdate(index, { comment: e.target.value })}
                    />
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <button
                      type="button"
                      className="designer-icon-btn"
                      title="Delete Index"
                      data-testid={`idx-delete-${index}`}
                      onClick={() => handleDelete(index)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
