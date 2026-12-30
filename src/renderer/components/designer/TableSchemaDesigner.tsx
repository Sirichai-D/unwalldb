import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Save, RotateCcw, Table, Layers, Link2, Code2, Zap } from 'lucide-react';
import type { WorkspaceTab } from '../../../shared/types/workspace';
import type { TableSchema, TableColumnDefinition, TableIndexDefinition, TableForeignKeyDefinition } from '../../../shared/types/designer';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { generateTableDDLDiff } from '../../../shared/ddl/table-ddl';
import { renameColumnRefs, afterColumnRenames, indexSignature } from '../../../shared/ddl/definitions';
import { isKey } from '../common/is-key';
import { ColumnDesigner } from './ColumnDesigner';
import { IndexesDesigner } from './IndexesDesigner';
import { ForeignKeysDesigner } from './ForeignKeysDesigner';
import { RealTimeDDLDiffPane } from './RealTimeDDLDiffPane';
import { TriggersDesigner, NEW_TRIGGER, type TriggerForm } from './TriggersDesigner';
import './designer.css';

export interface TableSchemaDesignerProps {
  tab: WorkspaceTab;
  initialSchema?: TableSchema;
  /** False while the designer's tab is hidden */
  isActive?: boolean;
  /** Given only when the designer owns its tab; the copy inside a table tab must not touch that tab's flags */
  setTabDirty?: (tabId: string, isDirty: boolean) => void;
  registerTabSaver?: (tabId: string, save: () => Promise<boolean>) => () => void;
  /** The schema now in the database, after a successful apply */
  onApplied?: (schema: TableSchema) => void;
}

type DesignerTabType = 'fields' | 'indexes' | 'foreignKeys' | 'triggers' | 'preview';

function createBlankSchema(tableName: string, database: string, dialect: DatabaseDialect): TableSchema {
  return {
    database: database || 'main',
    tableName: tableName || 'new_table',
    columns: [
      { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
      // SQLite stores no length
      { name: 'name', type: 'VARCHAR', length: dialect === 'sqlite' ? undefined : 255, notNull: true, primaryKey: false },
      { name: 'created_at', type: 'DATETIME', notNull: false, defaultValue: 'CURRENT_TIMESTAMP', primaryKey: false },
    ],
    indexes: [
      { name: 'PRIMARY', type: 'PRIMARY', columns: [{ name: 'id', order: 'ASC' }] },
    ],
    foreignKeys: [],
    engine: 'InnoDB',
    charset: 'utf8mb4',
  };
}

/**
 * A copy of a schema as the database has it: each column remembers its name there, so that
 * editing the name makes a RENAME COLUMN and not a DROP plus an ADD. New columns have none.
 */
function asSaved(schema: TableSchema): TableSchema {
  const copy: TableSchema = JSON.parse(JSON.stringify(schema));
  return { ...copy, columns: copy.columns.map((c) => ({ ...c, previousName: c.name })) };
}

// Indexes and foreign keys hold a saved column by its name in the database, so they follow it through
// any typing, and a new column by a key of its own. A name no column has is marked, so that it cannot
// be taken for a saved one.
const NEW_REF = '\0';

/** A column being edited. The key is only in the designer's state: the shown schema has none */
type DraftColumn = TableColumnDefinition & { draftKey?: string };
let draftKeys = 0;

const refOf = (column: DraftColumn) => column.previousName ?? column.draftKey;
const withDraftKeys = (columns: DraftColumn[]): DraftColumn[] =>
  columns.map((c) => (refOf(c) ? c : { ...c, draftKey: `${NEW_REF}${NEW_REF}${++draftKeys}` }));

/** The schema as the user sees it and as it is applied and compared: names for refs, and no draft keys */
function withShownRefs(schema: TableSchema, selfTable?: string): TableSchema {
  const show = (ref: string) =>
    schema.columns.find((c) => refOf(c) === ref)?.name ?? (ref.startsWith(NEW_REF) ? ref.slice(1) : ref);
  const shown = renameColumnRefs(schema, show, selfTable);
  return {
    ...shown,
    columns: schema.columns.map(({ draftKey: _key, ...column }: DraftColumn) => column),
    // a marked ref is one of this table's, also after a table not created yet got another name
    foreignKeys: shown.foreignKeys.map((f) => ({
      ...f,
      referencedColumns: f.referencedColumns.map((ref) => (ref.startsWith(NEW_REF) ? show(ref) : ref)),
    })),
  };
}

function withStoredRefs(schema: TableSchema, selfTable?: string): TableSchema {
  const columns = withDraftKeys(schema.columns);
  const store = (name: string) => {
    const column = columns.find((c) => c.name === name);
    return (column && refOf(column)) ?? NEW_REF + name;
  };
  return renameColumnRefs({ ...schema, columns }, store, selfTable);
}

/** The schema with other columns: what refers to a new column that is gone keeps its last name */
function withColumns(schema: TableSchema, columns: TableColumnDefinition[], selfTable?: string): TableSchema {
  const next = withDraftKeys(columns);
  const kept = new Set(next.map(refOf));
  const gone = new Map(
    schema.columns.flatMap((c: DraftColumn) => (c.draftKey && !kept.has(c.draftKey) ? [[c.draftKey, NEW_REF + c.name]] : []))
  );
  return renameColumnRefs({ ...schema, columns: next }, (ref) => gone.get(ref) ?? ref, selfTable);
}

/** Equal apart from key order and from unset, empty and unticked, which mean the same here */
function sameValue(a: unknown, b: unknown): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (_key, v) => {
      if (v === '' || v === null || v === false) return undefined;
      if (typeof v !== 'object' || Array.isArray(v)) return v;
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]));
    });
  return text(a) === text(b);
}

const executable = (statements: string[]) => statements.filter((s) => s.trim() && !s.trim().startsWith('--'));

/** The index as the dialect makes it: SQLite has no comments, methods or kinds other than UNIQUE */
function storedIndex(dialect: DatabaseDialect, i: TableIndexDefinition): TableIndexDefinition {
  if (dialect !== 'sqlite' || i.type === 'PRIMARY') return i;
  return { ...i, type: i.type === 'UNIQUE' ? 'UNIQUE' : 'NORMAL', method: i.method && 'BTREE', comment: undefined };
}

/**
 * What the database holds once the SQL for `current` has run. An edit the dialect makes no SQL for
 * (column order, a SQLite comment) is not in it.
 */
function schemaAfterApply(dialect: DatabaseDialect, original: TableSchema | null, current: TableSchema): TableSchema {
  // SQLite stores no comments or lengths, not even from CREATE or ADD COLUMN; a key only comes with
  // CREATE, and auto increment only on a key of one column
  const oneKey = current.columns.filter((c) => c.primaryKey).length === 1;
  const stored = (c: TableColumnDefinition): TableColumnDefinition => {
    if (dialect !== 'sqlite') return c;
    const primaryKey = !original && c.primaryKey;
    return {
      ...c,
      comment: undefined,
      length: undefined,
      decimals: undefined,
      primaryKey,
      autoIncrement: primaryKey && oneKey && c.autoIncrement,
    };
  };
  if (!original) {
    return { ...current, columns: current.columns.map(stored), indexes: current.indexes.map((i) => storedIndex(dialect, i)) };
  }

  const base = afterColumnRenames(original, current);
  const makesSql = (change: Partial<TableSchema>) =>
    executable(generateTableDDLDiff(dialect, base, { ...base, ...change }).statements).length > 0;
  const now = new Map(current.columns.map((c) => [c.name, c]));
  const had = new Set(base.columns.map((c) => c.name));
  // surviving columns keep their places, added ones go last
  const kept = base.columns.flatMap((before) => {
    const after = now.get(before.name);
    if (!after) return [];
    const changed = makesSql({ columns: base.columns.map((c) => (c === before ? after : c)) });
    if (!changed) return [before];
    // PostgreSQL has no ALTER here for auto increment, whatever else of the column goes through
    return [stored(dialect === 'postgres' ? { ...after, autoIncrement: before.autoIncrement } : after)];
  });
  const indexes = current.indexes.map((index) => {
    const before = base.indexes.find((i) => i.name === index.name);
    // an index is only rebuilt for what its signature holds, and a PRIMARY row is never altered from here
    return before && (before.type === 'PRIMARY' || indexSignature(before) === indexSignature(index))
      ? before
      : storedIndex(dialect, index);
  });
  const lostPrimary = base.indexes.filter((i) => i.type === 'PRIMARY' && !indexes.includes(i));
  const keysApply = sameValue(base.foreignKeys, current.foreignKeys) || makesSql({ foreignKeys: current.foreignKeys });
  return {
    ...current,
    columns: [...kept, ...current.columns.filter((c) => !had.has(c.name)).map(stored)],
    indexes: [...lostPrimary, ...indexes],
    foreignKeys: keysApply ? current.foreignKeys : base.foreignKeys,
  };
}

const COLUMN_PARTS: Partial<Record<keyof TableColumnDefinition, string>> = {
  type: 'type',
  length: 'length',
  decimals: 'decimals',
  notNull: 'not null',
  primaryKey: 'primary key',
  autoIncrement: 'auto increment',
  defaultValue: 'default',
  comment: 'comment',
};
const INDEX_PARTS: Partial<Record<keyof TableIndexDefinition, string>> = {
  type: 'type',
  columns: 'columns',
  method: 'method',
  comment: 'comment',
};

/** The names of the parts in which the two differ */
function changedParts<T extends object>(parts: Partial<Record<keyof T, string>>, a: T, b?: T): string {
  const keys = b ? (Object.keys(parts) as (keyof T)[]).filter((key) => !sameValue(a[key], b[key])) : [];
  return keys.map((key) => parts[key]).join(', ');
}

/** The edits in `wanted` that `saved` lacks, in words */
function notApplied(wanted: TableSchema, saved: TableSchema): string {
  const names = (s: TableSchema) => s.columns.map((c) => c.name);
  const changed = wanted.columns.flatMap((c) => {
    const has = saved.columns.find((s) => s.name === c.name);
    if (sameValue(c, has)) return [];
    const parts = changedParts(COLUMN_PARTS, c, has);
    return [`'${c.name}'${parts && ` (${parts})`}`];
  });
  const indexParts = wanted.indexes.flatMap((i) => {
    const parts = changedParts(INDEX_PARTS, i, saved.indexes.find((s) => s.name === i.name));
    return parts ? [`'${i.name}' ${parts}`] : [];
  });
  return [
    !sameValue(names(wanted), names(saved)) && 'column order',
    changed.length > 0 && `changes to column ${changed.join(', ')}`,
    !sameValue(wanted.indexes, saved.indexes) &&
      `index changes${indexParts.length > 0 ? ` (${indexParts.join('; ')})` : ''}`,
    !sameValue(wanted.foreignKeys, saved.foreignKeys) && 'foreign key changes',
  ]
    .filter(Boolean)
    .join(', ');
}

export const TableSchemaDesigner: React.FC<TableSchemaDesignerProps> = ({
  tab,
  initialSchema,
  isActive = true,
  setTabDirty,
  registerTabSaver,
  onApplied,
}) => {
  const sessionId = (tab.data?.sessionId as string) || tab.connectionId || 'default-session';
  const tabDatabase = (tab.data?.database as string) || tab.database || '';
  // A new table opened with no database in view: the user picks one in the header
  const [chosenDatabase, setChosenDatabase] = useState('');
  const database = tabDatabase || chosenDatabase;
  const tableName = (tab.data?.table as string) || (tab.data?.tableName as string) || tab.title || 'new_table';
  const dialect = ((tab.data?.dialect as DatabaseDialect) || 'sqlite').toLowerCase() as DatabaseDialect;

  const hasExistingTable = Boolean(tab.data?.table || tab.data?.tableName);

  const [activeTab, setActiveTab] = useState<DesignerTabType>('fields');
  const [originalSchema, setOriginalSchema] = useState<TableSchema | null>(
    initialSchema ? asSaved(initialSchema) : null
  );
  const [currentSchema, setCurrentSchema] = useState<TableSchema>(
    initialSchema ? asSaved(initialSchema) : withStoredRefs(createBlankSchema(tableName, database, dialect))
  );
  const [isLoading, setIsLoading] = useState<boolean>(!initialSchema && hasExistingTable);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const needsDatabase = !tabDatabase && !originalSchema && !hasExistingTable;
  const missingDatabase = needsDatabase && !chosenDatabase;
  const [databaseChoices, setDatabaseChoices] = useState<string[]>([]);

  // Held here, not in the Triggers sub-tab, so typed text outlives a sub-tab switch and counts as unsaved
  const [triggerForm, setTriggerForm] = useState<TriggerForm>({ draft: NEW_TRIGGER, saved: NEW_TRIGGER });
  const isTriggerDirty = !sameValue(triggerForm.draft, triggerForm.saved);

  const selfTable = originalSchema?.tableName;
  // The schema as shown and applied: indexes and foreign keys under the columns' current names
  const shownSchema = useMemo(() => withShownRefs(currentSchema, selfTable), [currentSchema, selfTable]);

  // Real-time 0ms Synchronous DDL Diff Generator
  const diffResult = useMemo(() => {
    // an index SQLite makes in another way than asked is not made again on every Apply
    const indexes = shownSchema.indexes.map((i) => storedIndex(dialect, i));
    return generateTableDDLDiff(dialect, originalSchema, { ...shownSchema, indexes });
  }, [dialect, originalSchema, shownSchema]);

  // Compared with what was loaded, not by the SQL made: some edits make none
  const isSchemaDirty = useMemo(
    () => !sameValue(shownSchema, originalSchema ?? createBlankSchema(tableName, database, dialect)),
    [originalSchema, shownSchema, tableName, database, dialect]
  );
  // What closing would lose
  const isDirty = isSchemaDirty || isTriggerDirty;
  // A new table can be created as it stands
  const hasChanges = !originalSchema || isDirty;

  useEffect(() => {
    if (!needsDatabase) return;
    let alive = true;
    window.unwalldbApi.connection
      .listDatabases(sessionId)
      .then((dbs) => {
        if (!alive) return;
        setDatabaseChoices(dbs);
        // one database to choose from is chosen
        if (dbs.length === 1) chooseDatabase(dbs[0]);
      })
      .catch(() => alive && setDatabaseChoices([]));
    return () => {
      alive = false;
    };
  }, [needsDatabase, sessionId]);

  const chooseDatabase = (db: string) => {
    setChosenDatabase(db);
    setCurrentSchema((s) => ({ ...s, database: db || 'main' }));
  };

  useEffect(() => {
    setTabDirty?.(tab.id, isDirty);
  }, [isDirty, tab.id, setTabDirty]);

  const originalRef = useRef(originalSchema);
  originalRef.current = originalSchema;
  // Schema edits only: a trigger being typed does not stop a reload
  const hasEditsRef = useRef(false);
  hasEditsRef.current = originalSchema !== null && isSchemaDirty;
  // The name the table has in the database, which a rename being typed does not change yet
  const savedNameRef = useRef(tableName);

  // The table was renamed, here or elsewhere: follow it, keeping the other edits
  useEffect(() => {
    const was = savedNameRef.current;
    if (!hasExistingTable || tableName === was) return;
    savedNameRef.current = tableName;
    const follow = (schema: TableSchema): TableSchema => ({
      ...schema,
      // unless another name is being typed
      tableName: schema.tableName === was ? tableName : schema.tableName,
      foreignKeys: schema.foreignKeys.map((f) =>
        f.referencedTable === was ? { ...f, referencedTable: tableName } : f
      ),
    });
    setOriginalSchema((schema) => schema && follow(schema));
    setCurrentSchema(follow);
  }, [tableName, hasExistingTable]);

  // Load the schema, and again on return to a clean designer: the table may have changed meanwhile
  useEffect(() => {
    let isMounted = true;
    const wouldLoseEdits = () => hasEditsRef.current;
    const nothingToLoad = originalRef.current === null && !hasExistingTable;
    if (isActive && !initialSchema && !nothingToLoad && !wouldLoseEdits() && window.unwalldbApi?.designer) {
      if (!originalRef.current) setIsLoading(true);
      window.unwalldbApi.designer
        .getTableSchema(sessionId, database, savedNameRef.current)
        .then((schema) => {
          if (isMounted && schema && !wouldLoseEdits()) {
            setOriginalSchema(asSaved(schema));
            setCurrentSchema(asSaved(schema));
          }
        })
        .catch((err) => {
          if (isMounted) {
            setStatusMessage({ text: `Failed to load schema: ${err.message}`, type: 'error' });
          }
        })
        .finally(() => {
          if (isMounted) setIsLoading(false);
        });
    }
    return () => {
      isMounted = false;
    };
  }, [initialSchema, sessionId, database, tableName, isActive]);

  // Apply Changes Handler. Ctrl+S, the button and "Save" in the close prompt share one run,
  // so DDL is not run twice.
  const applyInFlightRef = useRef<Promise<boolean> | null>(null);
  const handleApplyChanges = useCallback(async (): Promise<boolean> => {
    if (applyInFlightRef.current) return applyInFlightRef.current;

    if (!window.unwalldbApi?.designer?.applySchemaDiff) {
      setStatusMessage({ text: 'Designer API not available', type: 'error' });
      return false;
    }
    if (missingDatabase) {
      setStatusMessage({ text: 'Choose a database to create the table in', type: 'error' });
      return false;
    }

    // A rename onto a name the table already has would need the statements in an order not worked out here
    const savedNames = new Set(originalSchema?.columns.map((c) => c.name));
    if (currentSchema.columns.some((c) => c.previousName && c.previousName !== c.name && savedNames.has(c.name))) {
      setStatusMessage({
        text: 'Rename and remove/reuse of the same column name in one Apply is not supported — apply in two steps',
        type: 'error',
      });
      return false;
    }

    const executableStatements = executable(diffResult.statements);
    // Apply Changes never creates a trigger: say so where the draft is, and report it unsaved
    const triggerPending = 'Trigger not applied: use Apply Trigger';
    const showTrigger = () => {
      if (isTriggerDirty) setActiveTab('triggers');
      return isTriggerDirty;
    };

    if (executableStatements.length === 0) {
      if (originalSchema && !isSchemaDirty) {
        const pending = showTrigger();
        setStatusMessage(
          pending ? { text: triggerPending, type: 'error' } : { text: 'No changes to apply', type: 'success' }
        );
        return !pending;
      }
      const left = originalSchema
        ? notApplied(shownSchema, schemaAfterApply(dialect, originalSchema, shownSchema))
        : '';
      setStatusMessage({
        text: `These changes cannot be applied${left ? `: ${left}` : ''}. See SQL Preview.`,
        type: 'error',
      });
      return false;
    }

    const run = async (): Promise<boolean> => {
      setIsSaving(true);
      setStatusMessage(null);

      try {
        const res = await window.unwalldbApi.designer.applySchemaDiff(sessionId, executableStatements, database);
        if (res.success) {
          const saved = schemaAfterApply(dialect, originalSchema, shownSchema);
          // A renamed PostgreSQL table stays in its schema, which the typed name may not repeat
          const before = originalSchema?.tableName ?? '';
          if (dialect === 'postgres' && saved.tableName !== before && !saved.tableName.includes('.')) {
            saved.tableName = before.slice(0, before.lastIndexOf('.') + 1) + saved.tableName;
          }
          savedNameRef.current = saved.tableName;
          setOriginalSchema(asSaved(saved));
          // The columns now go by their new names in the database, also in edits made meanwhile
          const applied = new Map(currentSchema.columns.map((c) => [refOf(c), c.name]));
          setCurrentSchema((now) => {
            const shown = withShownRefs(now, selfTable);
            const next = {
              ...shown,
              tableName: shown.tableName === currentSchema.tableName ? saved.tableName : shown.tableName,
              columns: now.columns.map((c, i) => {
                const savedName = applied.get(refOf(c));
                return savedName === undefined ? c : { ...shown.columns[i], previousName: savedName };
              }),
            };
            return withStoredRefs(next, saved.tableName);
          });
          onApplied?.(saved);
          const left = notApplied(shownSchema, saved);
          const trigger = showTrigger();
          if (left || trigger) {
            const problems = [left && `Not applied: ${left}`, trigger && triggerPending].filter(Boolean).join('. ');
            setStatusMessage({ text: `${res.executedCount} statements executed. ${problems}`, type: 'error' });
            return false;
          }
          setStatusMessage({
            text: `Schema updated successfully (${res.executedCount} statements executed)`,
            type: 'success',
          });
          return true;
        } else {
          setStatusMessage({
            text: res.error || 'Failed to apply schema changes',
            type: 'error',
          });
          return false;
        }
      } catch (err: any) {
        setStatusMessage({
          text: err.message || 'Error executing schema changes',
          type: 'error',
        });
        return false;
      } finally {
        setIsSaving(false);
      }
    };
    applyInFlightRef.current = run().finally(() => {
      applyInFlightRef.current = null;
    });
    return applyInFlightRef.current;
  }, [sessionId, diffResult, currentSchema, shownSchema, originalSchema, selfTable, onApplied, dialect, isSchemaDirty, isTriggerDirty, database, missingDatabase]);

  const applyRef = useRef(handleApplyChanges);
  applyRef.current = handleApplyChanges;
  useEffect(() => registerTabSaver?.(tab.id, () => applyRef.current()), [tab.id, registerTabSaver]);

  // Revert Changes Handler
  const handleRevertChanges = useCallback(() => {
    setTriggerForm((form) => ({ ...form, draft: form.saved }));
    if (originalSchema) {
      setCurrentSchema(JSON.parse(JSON.stringify(originalSchema)));
      setStatusMessage({ text: 'Changes reverted to original schema', type: 'success' });
    } else {
      setCurrentSchema(withStoredRefs(createBlankSchema(tableName, database, dialect)));
      setStatusMessage({ text: 'Reset to default empty table schema', type: 'success' });
    }
  }, [originalSchema, tableName, database, dialect]);

  // Global Ctrl+S shortcut to save
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && isKey(e, 's')) {
        // inert also covers the copy inside a hidden table tab, which is not told isActive
        if (!isActive || containerRef.current?.closest('[inert]')) return;
        e.preventDefault();
        handleApplyChanges();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleApplyChanges, isActive]);

  const availableColNames = useMemo(
    () => currentSchema.columns.map((c) => c.name),
    [currentSchema.columns]
  );

  return (
    <div ref={containerRef} className="designer-container" data-testid="table-schema-designer">
      {/* 1. Header Toolbar */}
      <header className="designer-header">
        <div className="designer-table-meta">
          <input
            type="text"
            className="designer-table-input"
            value={currentSchema.tableName}
            placeholder="table_name"
            data-testid="designer-table-name"
            onChange={(e) => setCurrentSchema({ ...currentSchema, tableName: e.target.value })}
          />
          <span className="designer-dialect-badge" data-testid="designer-dialect">
            {dialect}
          </span>
          <span className="designer-target" data-testid="designer-target">
            in {tab.connectionName ? `${tab.connectionName} › ` : ''}
            {needsDatabase ? (
              <select
                className="designer-target-select"
                value={chosenDatabase}
                onChange={(e) => chooseDatabase(e.target.value)}
                aria-label="Database to create the table in"
                data-testid="designer-target-db"
              >
                <option value="">Choose a database…</option>
                {databaseChoices.map((db) => (
                  <option key={db} value={db}>
                    {db}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{database || 'default'}</strong>
            )}
          </span>
          {statusMessage && (
            <span
              className={`designer-status-msg ${
                statusMessage.type === 'success' ? 'designer-status-success' : 'designer-status-error'
              }`}
              data-testid="designer-status-msg"
            >
              {statusMessage.text}
            </span>
          )}
        </div>

        <div className="designer-actions">
          <button
            type="button"
            className="designer-btn designer-btn-secondary"
            onClick={handleRevertChanges}
            disabled={!hasChanges || isSaving}
            data-testid="designer-revert-btn"
          >
            <RotateCcw size={14} /> Revert
          </button>
          <button
            type="button"
            className="designer-btn designer-btn-primary"
            onClick={handleApplyChanges}
            disabled={!hasChanges || isSaving || missingDatabase}
            title={missingDatabase ? 'Choose a database first' : undefined}
            data-testid="designer-save-btn"
          >
            <Save size={14} /> {isSaving ? 'Applying...' : 'Apply Changes'}
          </button>
        </div>
      </header>

      {/* 2. Designer Navigation Tabs */}
      <nav className="designer-nav-tabs">
        <button
          type="button"
          className={`designer-nav-tab ${activeTab === 'fields' ? 'active' : ''}`}
          onClick={() => setActiveTab('fields')}
          data-testid="tab-fields"
        >
          <Table size={13} color="#34d399" style={{ display: 'inline', marginRight: '6px', verticalAlign: 'middle' }} />
          Fields ({currentSchema.columns.length})
        </button>
        <button
          type="button"
          className={`designer-nav-tab ${activeTab === 'indexes' ? 'active' : ''}`}
          onClick={() => setActiveTab('indexes')}
          data-testid="tab-indexes"
        >
          <Layers size={13} color="#38bdf8" style={{ display: 'inline', marginRight: '6px', verticalAlign: 'middle' }} />
          Indexes ({currentSchema.indexes.length})
        </button>
        <button
          type="button"
          className={`designer-nav-tab ${activeTab === 'foreignKeys' ? 'active' : ''}`}
          onClick={() => setActiveTab('foreignKeys')}
          data-testid="tab-foreign-keys"
        >
          <Link2 size={13} color="#c084fc" style={{ display: 'inline', marginRight: '6px', verticalAlign: 'middle' }} />
          Foreign Keys ({currentSchema.foreignKeys.length})
        </button>
        <button
          type="button"
          className={`designer-nav-tab ${activeTab === 'triggers' ? 'active' : ''}`}
          onClick={() => setActiveTab('triggers')}
          data-testid="tab-triggers"
        >
          <Zap size={13} color="#f59e0b" style={{ display: 'inline', marginRight: '6px', verticalAlign: 'middle' }} />
          Triggers
        </button>
        <button
          type="button"
          className={`designer-nav-tab ${activeTab === 'preview' ? 'active' : ''}`}
          onClick={() => setActiveTab('preview')}
          data-testid="tab-preview"
        >
          <Code2 size={13} color="#60a5fa" style={{ display: 'inline', marginRight: '6px', verticalAlign: 'middle' }} />
          SQL Preview
          {diffResult.statements.length > 0 && (
            <span
              style={{
                marginLeft: '6px',
                background: 'var(--accent-color, #0078d4)',
                color: '#fff',
                borderRadius: '8px',
                padding: '0 5px',
                fontSize: '10px',
              }}
            >
              {diffResult.statements.length}
            </span>
          )}
        </button>
      </nav>

      {/* 3. Tab Body Content */}
      <main style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {isLoading ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#888' }}>
            Loading table schema...
          </div>
        ) : (
          <>
            {activeTab === 'fields' && (
              <ColumnDesigner
                columns={currentSchema.columns}
                dialect={dialect}
                onChange={(columns: TableColumnDefinition[]) =>
                  setCurrentSchema(withColumns(currentSchema, columns, selfTable))
                }
              />
            )}
            {activeTab === 'indexes' && (
              <IndexesDesigner
                indexes={shownSchema.indexes}
                availableColumns={availableColNames}
                onChange={(indexes: TableIndexDefinition[]) =>
                  setCurrentSchema(withStoredRefs({ ...shownSchema, columns: currentSchema.columns, indexes }, selfTable))
                }
              />
            )}
            {activeTab === 'foreignKeys' && (
              <ForeignKeysDesigner
                foreignKeys={shownSchema.foreignKeys}
                availableColumns={availableColNames}
                onChange={(foreignKeys: TableForeignKeyDefinition[]) =>
                  setCurrentSchema(withStoredRefs({ ...shownSchema, columns: currentSchema.columns, foreignKeys }, selfTable))
                }
              />
            )}
            {activeTab === 'triggers' && (
              <TriggersDesigner
                sessionId={sessionId}
                database={database}
                tableName={currentSchema.tableName || tableName}
                dialect={dialect}
                form={triggerForm}
                isDirty={isTriggerDirty}
                onFormChange={setTriggerForm}
              />
            )}
            {activeTab === 'preview' && (
              <RealTimeDDLDiffPane diffResult={diffResult} dialect={dialect} />
            )}
          </>
        )}
      </main>
    </div>
  );
};
