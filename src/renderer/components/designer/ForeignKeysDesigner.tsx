import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { TableForeignKeyDefinition } from '../../../shared/types/designer';

export interface ForeignKeysDesignerProps {
  foreignKeys: TableForeignKeyDefinition[];
  onChange: (foreignKeys: TableForeignKeyDefinition[]) => void;
  availableColumns: string[];
}

export const ForeignKeysDesigner: React.FC<ForeignKeysDesignerProps> = ({
  foreignKeys,
  onChange,
  availableColumns,
}) => {
  const handleUpdate = (index: number, updates: Partial<TableForeignKeyDefinition>) => {
    const next = [...foreignKeys];
    next[index] = { ...next[index], ...updates };
    onChange(next);
  };

  const handleAdd = () => {
    const defaultCol = availableColumns[0] || 'id';
    const nextFk: TableForeignKeyDefinition = {
      name: `fk_rel_${foreignKeys.length + 1}`,
      columns: [defaultCol],
      referencedTable: 'ref_table',
      referencedColumns: ['id'],
      onDelete: 'NO ACTION',
      onUpdate: 'NO ACTION',
    };
    onChange([...foreignKeys, nextFk]);
  };

  const handleDelete = (index: number) => {
    const next = foreignKeys.filter((_, i) => i !== index);
    onChange(next);
  };

  return (
    <div className="designer-panel" data-testid="foreign-keys-designer">
      <div className="designer-toolbar">
        <button
          type="button"
          className="designer-btn designer-btn-primary"
          onClick={handleAdd}
          data-testid="add-fk-btn"
        >
          <Plus size={14} /> Add Foreign Key
        </button>
        <span style={{ fontSize: '11px', color: 'var(--text-secondary, #888)' }}>
          {foreignKeys.length} foreign keys defined
        </span>
      </div>

      <div className="designer-grid-wrapper">
        <table className="designer-grid">
          <thead>
            <tr>
              <th style={{ width: '36px', textAlign: 'center' }}>#</th>
              <th>Constraint Name</th>
              <th>Column(s)</th>
              <th>Referenced Table</th>
              <th>Referenced Column(s)</th>
              <th style={{ width: '120px' }}>On Delete</th>
              <th style={{ width: '120px' }}>On Update</th>
              <th style={{ width: '60px', textAlign: 'center' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {foreignKeys.map((fk, index) => {
              const localColsStr = fk.columns.join(', ');
              const refColsStr = fk.referencedColumns.join(', ');
              return (
                <tr key={index} data-testid={`fk-row-${index}`}>
                  <td style={{ textAlign: 'center', color: '#888' }}>{index + 1}</td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={fk.name}
                      placeholder="fk_name"
                      data-testid={`fk-name-${index}`}
                      onChange={(e) => handleUpdate(index, { name: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={localColsStr}
                      placeholder="col1, col2"
                      data-testid={`fk-local-cols-${index}`}
                      onChange={(e) => {
                        const parsed = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
                        handleUpdate(index, { columns: parsed });
                      }}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={fk.referencedTable}
                      placeholder="target_table"
                      data-testid={`fk-ref-table-${index}`}
                      onChange={(e) => handleUpdate(index, { referencedTable: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      className="designer-cell-input"
                      value={refColsStr}
                      placeholder="ref_col1, ref_col2"
                      data-testid={`fk-ref-cols-${index}`}
                      onChange={(e) => {
                        const parsed = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
                        handleUpdate(index, { referencedColumns: parsed });
                      }}
                    />
                  </td>
                  <td>
                    <select
                      className="designer-cell-select"
                      value={fk.onDelete || 'NO ACTION'}
                      onChange={(e) => handleUpdate(index, { onDelete: e.target.value as any })}
                    >
                      <option value="NO ACTION">NO ACTION</option>
                      <option value="CASCADE">CASCADE</option>
                      <option value="SET NULL">SET NULL</option>
                      <option value="RESTRICT">RESTRICT</option>
                      <option value="SET DEFAULT">SET DEFAULT</option>
                    </select>
                  </td>
                  <td>
                    <select
                      className="designer-cell-select"
                      value={fk.onUpdate || 'NO ACTION'}
                      onChange={(e) => handleUpdate(index, { onUpdate: e.target.value as any })}
                    >
                      <option value="NO ACTION">NO ACTION</option>
                      <option value="CASCADE">CASCADE</option>
                      <option value="SET NULL">SET NULL</option>
                      <option value="RESTRICT">RESTRICT</option>
                      <option value="SET DEFAULT">SET DEFAULT</option>
                    </select>
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <button
                      type="button"
                      className="designer-icon-btn"
                      title="Delete Foreign Key"
                      data-testid={`fk-delete-${index}`}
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
