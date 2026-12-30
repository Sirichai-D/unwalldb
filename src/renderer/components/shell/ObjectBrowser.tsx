import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Table2,
  Pencil,
  Plus,
  RefreshCw,
  Upload,
  Download,
} from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type { DatabaseObjectSummary } from '../../../shared/types/table';
import './ObjectBrowser.css';

export interface ObjectBrowserProps {
  sessionId: string;
  database: string;
  dialect: DatabaseDialect;
  onOpenObject: (obj: DatabaseObjectSummary) => void;
  onDesignObject: (obj: DatabaseObjectSummary) => void;
  onNewTable: () => void;
  onImportObject: (obj?: DatabaseObjectSummary) => void;
  onExportObject: (obj?: DatabaseObjectSummary) => void;
}

export const ObjectBrowser: React.FC<ObjectBrowserProps> = ({
  sessionId,
  database,
  dialect,
  onOpenObject,
  onDesignObject,
  onNewTable,
  onImportObject,
  onExportObject,
}) => {
  const [objects, setObjects] = useState<DatabaseObjectSummary[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState<string>('');
  const [selectedSchema, setSelectedSchema] = useState<string>('ALL');
  const [selectedName, setSelectedName] = useState<string | null>(null);

  const loadObjects = useCallback(async () => {
    if (!sessionId || !database) return;
    setIsLoading(true);
    setError(null);
    try {
      if (window.unwalldbApi?.table?.listObjects) {
        const list = await window.unwalldbApi.table.listObjects(sessionId, database);
        setObjects(list.filter((o) => o.kind === 'table' || o.kind === 'collection'));
      } else {
        setObjects([]);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load database objects.');
    } finally {
      setIsLoading(false);
    }
  }, [sessionId, database]);

  useEffect(() => {
    setSelectedSchema('ALL');
  }, [sessionId, database]);

  useEffect(() => {
    void loadObjects();
  }, [loadObjects]);

  const availableSchemas = useMemo(
    () =>
      Array.from(
        new Set(objects.map((o) => o.schema).filter((s): s is string => Boolean(s)))
      ).sort((a, b) => (a === 'public' ? -1 : b === 'public' ? 1 : a.localeCompare(b))),
    [objects]
  );

  const visibleObjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return objects
      .filter((o) => (selectedSchema === 'ALL' || o.schema === selectedSchema) && o.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [objects, search, selectedSchema]);

  // A table hidden by the search or the schema filter is not acted on
  const selectedObj = visibleObjects.find((o) => o.name === selectedName) || null;
  const noun = dialect === 'mongodb' ? 'collections' : 'tables';

  return (
    <div className="object-browser" data-testid="object-browser">
      <div className="ob-toolbar">
        <div className="ob-actions">
          <button
            type="button"
            className="ob-btn primary"
            disabled={!selectedObj}
            title={!selectedObj ? 'Select an object first' : `Open ${selectedObj.name}`}
            onClick={() => selectedObj && onOpenObject(selectedObj)}
            data-testid="ob-open-btn"
          >
            <Table2 size={14} /> Open
          </button>
          <button
            type="button"
            className="ob-btn"
            disabled={!selectedObj}
            title={!selectedObj ? 'Select a table first' : `Design ${selectedObj.name}`}
            onClick={() => selectedObj && onDesignObject(selectedObj)}
            data-testid="ob-design-btn"
          >
            <Pencil size={14} /> Design
          </button>
          <button
            type="button"
            className="ob-btn"
            onClick={onNewTable}
            title={`Create a new table in ${database}`}
            data-testid="ob-new-table-btn"
          >
            <Plus size={14} /> New Table
          </button>
          <button
            type="button"
            className="ob-btn"
            onClick={() => void loadObjects()}
            disabled={isLoading}
            data-testid="ob-refresh-btn"
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <button
            type="button"
            className="ob-btn"
            onClick={() => onImportObject(selectedObj || undefined)}
            title={selectedObj ? `Import into ${selectedObj.name}` : `Import into ${database}`}
            data-testid="ob-import-btn"
          >
            <Download size={14} /> Import
          </button>
          <button
            type="button"
            className="ob-btn"
            disabled={!selectedObj}
            title={!selectedObj ? 'Select an object to export' : `Export ${selectedObj.name}`}
            onClick={() => selectedObj && onExportObject(selectedObj)}
            data-testid="ob-export-btn"
          >
            <Upload size={14} /> Export
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {(availableSchemas.length > 1 ||
            (dialect === 'postgres' && availableSchemas.length > 0)) && (
            <select
              className="ob-search"
              style={{ minWidth: 150 }}
              data-testid="object-browser-schema-filter"
              value={selectedSchema}
              onChange={(e) => setSelectedSchema(e.target.value)}
            >
              <option value="ALL">All Schemas</option>
              {availableSchemas.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            className="ob-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Filter ${noun} in ${database}...`}
            data-testid="object-browser-search"
          />
        </div>
      </div>

      {error && (
        <div className="cs-error-banner" style={{ margin: '10px 14px 0' }}>
          {error}
        </div>
      )}

      {visibleObjects.length === 0 ? (
        <div className="ob-empty">{isLoading ? `Loading ${noun}...` : `No ${noun} found in "${database}".`}</div>
      ) : (
        <div
          className="ob-grid"
          data-testid="object-browser-grid"
          // the list only scrolls sideways, so the wheel does that too (Shift+wheel already does)
          onWheel={(e) => {
            if (e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {visibleObjects.map((obj) => (
            <button
              key={obj.name}
              type="button"
              className="ob-item"
              aria-pressed={obj === selectedObj}
              onClick={() => setSelectedName(obj.name)}
              onDoubleClick={() => onOpenObject(obj)}
              data-testid={`ob-row-${obj.name}`}
            >
              <Table2 size={16} color="#34d399" />
              <span>{obj.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
