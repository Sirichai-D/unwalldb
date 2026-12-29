import React, { useState, useEffect, useRef } from 'react';
import { Plus, X, Check, Filter } from 'lucide-react';
import type { TableColumnMeta, FilterOperator, TableFilterRule } from '../../../shared/types/table';

export interface FilterCondition extends TableFilterRule {
  id: string;
  column: string;
  operator: FilterOperator;
  value: any;
  enabled: boolean;
}

export interface FilterBarProps {
  columns: TableColumnMeta[];
  filters: FilterCondition[];
  enabled: boolean;
  onFilterChange: (filters: FilterCondition[]) => void;
  onEnabledToggle: (enabled: boolean) => void;
  onApply: (filters: FilterCondition[]) => void;
  onClearAll: () => void;
}

const OPERATORS: { label: string; value: FilterOperator }[] = [
  { label: '=', value: '=' },
  { label: '!=', value: '!=' },
  { label: '<', value: '<' },
  { label: '<=', value: '<=' },
  { label: '>', value: '>' },
  { label: '>=', value: '>=' },
  { label: 'LIKE', value: 'LIKE' },
  { label: 'NOT LIKE', value: 'NOT LIKE' },
  { label: 'CONTAINS', value: 'CONTAINS' },
  { label: 'IN', value: 'IN' },
  { label: 'IS NULL', value: 'IS NULL' },
  { label: 'IS NOT NULL', value: 'IS NOT NULL' },
];

export const FilterBar: React.FC<FilterBarProps> = ({
  columns,
  filters,
  enabled,
  onFilterChange,
  onEnabledToggle,
  onApply,
  onClearAll,
}) => {
  const [localFilters, setLocalFilters] = useState<FilterCondition[]>(filters);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    setLocalFilters(filters);
  }, [filters]);

  const notifyChange = (updated: FilterCondition[], immediate = false) => {
    setLocalFilters(updated);
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    if (immediate) {
      onFilterChange(updated);
    } else {
      debounceTimerRef.current = setTimeout(() => {
        onFilterChange(updated);
      }, 400);
    }
  };

  const handleAddCondition = () => {
    const firstCol = columns[0]?.name || 'id';
    const newCondition: FilterCondition = {
      id: `filter-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      column: firstCol,
      operator: '=',
      value: undefined, // not sent until a value is typed
      enabled: true,
    };
    notifyChange([...localFilters, newCondition], true);
  };

  const handleRemoveCondition = (id: string) => {
    notifyChange(localFilters.filter((f) => f.id !== id), true);
  };

  const handleUpdateCondition = (id: string, updates: Partial<FilterCondition>, immediate = false) => {
    const updated = localFilters.map((f) => (f.id === id ? { ...f, ...updates } : f));
    notifyChange(updated, immediate);
  };

  const cancelPending = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
  };

  const handleApplyNow = () => {
    cancelPending();
    onApply(localFilters);
  };

  return (
    <div className={`grid-filter-bar ${!enabled ? 'filter-disabled' : ''}`} data-testid="grid-filter-bar">
      <div className="filter-bar-header">
        <label className="filter-master-toggle-label">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onEnabledToggle(e.target.checked)}
            data-testid="filter-master-toggle"
          />
          <Filter size={13} className="filter-icon" />
          <span>Filter Enabled</span>
        </label>

        <div className="filter-bar-actions">
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            onClick={handleAddCondition}
            data-testid="filter-add-btn"
          >
            <Plus size={12} />
            <span>Add Condition</span>
          </button>
          {localFilters.length > 0 && (
            <button
              type="button"
              className="fluent-btn-subtle btn-xs"
              onClick={() => {
                cancelPending();
                onClearAll();
              }}
              data-testid="filter-clear-all-btn"
            >
              Clear All
            </button>
          )}
          <button
            type="button"
            className="fluent-btn-primary btn-xs"
            onClick={handleApplyNow}
            data-testid="filter-apply-btn"
          >
            <Check size={12} />
            <span>Apply</span>
          </button>
        </div>
      </div>

      {localFilters.length > 0 && (
        <div className="filter-conditions-list" data-testid="filter-conditions-list">
          {localFilters.map((condition) => {
            const isNullOp = condition.operator === 'IS NULL' || condition.operator === 'IS NOT NULL';
            return (
              <div
                key={condition.id}
                className={`filter-condition-row ${!condition.enabled ? 'condition-inactive' : ''}`}
                data-testid={`filter-condition-row-${condition.id}`}
              >
                <input
                  type="checkbox"
                  checked={condition.enabled}
                  onChange={(e) => handleUpdateCondition(condition.id, { enabled: e.target.checked }, true)}
                  data-testid={`filter-condition-enable-${condition.id}`}
                  title="Enable condition"
                />

                <select
                  value={condition.column}
                  onChange={(e) => handleUpdateCondition(condition.id, { column: e.target.value }, true)}
                  data-testid={`filter-column-select-${condition.id}`}
                  className="fluent-select-xs"
                >
                  {columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <select
                  value={condition.operator}
                  onChange={(e) =>
                    handleUpdateCondition(condition.id, { operator: e.target.value as FilterOperator }, true)
                  }
                  data-testid={`filter-operator-select-${condition.id}`}
                  className="fluent-select-xs"
                >
                  {OPERATORS.map((op) => (
                    <option key={op.value} value={op.value}>
                      {op.label}
                    </option>
                  ))}
                </select>

                {!isNullOp && (
                  <input
                    type="text"
                    value={condition.value ?? ''}
                    placeholder={condition.operator === 'IN' ? 'val1, val2...' : 'Value...'}
                    onChange={(e) => handleUpdateCondition(condition.id, { value: e.target.value }, false)}
                    onKeyDown={(e) => e.key === 'Enter' && handleApplyNow()}
                    onBlur={() => {
                      cancelPending();
                      onFilterChange(localFilters);
                    }}
                    data-testid={`filter-value-input-${condition.id}`}
                    className="fluent-input-xs filter-value-input"
                  />
                )}

                <button
                  type="button"
                  className="fluent-btn-icon-xs"
                  onClick={() => handleRemoveCondition(condition.id)}
                  data-testid={`filter-remove-btn-${condition.id}`}
                  title="Remove condition"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
