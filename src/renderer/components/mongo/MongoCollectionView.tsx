import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileCode2, FileJson, Plus, RefreshCw, Table2, Trash2 } from 'lucide-react';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { useConnection } from '../../contexts/ConnectionContext';
import { VirtualDataGrid, type VirtualDataGridProps } from '../grid/VirtualDataGrid';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { isKey } from '../common/is-key';
import type { MongoDocument, MongoFindResult } from '../../../shared/types/mongo-document';
import './mongo.css';

const PAGE_SIZE = 50;

/** A value that reads as one thing: a scalar, or an Extended JSON wrapper */
function leafText(value: any): string | null {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return value.length === 0 ? '[]' : null;
  const keys = Object.keys(value);
  if (keys.length === 0) return '{}';
  const [key] = keys;
  if (keys.length !== 1) return null;
  const inner = value[key];
  if (key === '$oid') return `ObjectId("${inner}")`;
  if (key === '$date') return typeof inner === 'string' ? inner : `Date(${inner.$numberLong})`;
  if (key === '$numberLong' || key === '$numberDecimal' || key === '$numberDouble') return String(inner);
  if (key === '$binary') return `Binary(${inner.subType}, ${inner.base64.slice(0, 40)})`;
  return key.startsWith('$') ? JSON.stringify(value) : null;
}

/** One field; nested objects and arrays render their children only when opened */
const Field: React.FC<{ name: string; value: any }> = ({ name, value }) => {
  const [open, setOpen] = useState(false);
  const leaf = leafText(value);
  if (leaf !== null) {
    return (
      <div className="mongo-field">
        <span className="mongo-key">{name}:</span> <span className="mongo-value">{leaf}</span>
      </div>
    );
  }
  const entries = Object.entries(value);
  return (
    <div className="mongo-field">
      <button type="button" className="mongo-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} <span className="mongo-key">{name}</span>{' '}
        {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
      </button>
      {open && (
        <div className="mongo-children">
          {entries.map(([key, inner]) => (
            <Field key={key} name={key} value={inner} />
          ))}
        </div>
      )}
    </div>
  );
};

/** Memoised: typing in the editor must not parse and render every card again */
const Fields = React.memo(({ text }: { text: string }) => (
  <>
    {Object.entries(JSON.parse(text))
      .filter(([name]) => name !== '_id')
      .map(([name, value]) => (
        <Field key={name} name={name} value={value} />
      ))}
  </>
));

const isJsonObject = (text: string): string | null => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? null : 'it must be a JSON object';
  } catch (err: any) {
    return err.message;
  }
};

/** `id` is null for a new document */
interface Draft {
  id: string | null;
  original: string;
  text: string;
}

type Query = { filter: string; sort: string; page: number };

const DocumentList: React.FC<VirtualDataGridProps & { onDraftDirty: (dirty: boolean) => void }> = ({
  tab,
  isActive = true,
  importedTarget,
  onDraftDirty,
}) => {
  const { registerTabSaver, updateStatusBar } = useWorkspace();
  const { activeSessions, profiles } = useConnection();
  const sessionId = tab.sessionId || (tab.data?.sessionId as string) || (tab.connectionId as string) || '';
  const database = tab.database || '';
  const collection = (tab.data?.tableName as string) || tab.title;
  const profileId = activeSessions.get(sessionId)?.profileId ?? tab.profileId;
  const readOnly = profiles.find((p) => p.id === profileId)?.readOnly === true;

  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState('');
  const [query, setQuery] = useState<Query>({ filter: '', sort: '', page: 0 });
  const [queryError, setQueryError] = useState<string | null>(null);
  const [result, setResult] = useState<MongoFindResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);
  const [pendingDiscard, setPendingDiscard] = useState<(() => void) | null>(null);
  const requestRef = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);

  const isDirty = draft !== null && draft.text !== draft.original;
  useEffect(() => onDraftDirty(isDirty), [isDirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(
    async (next: Query) => {
      const request = ++requestRef.current;
      setIsLoading(true);
      try {
        const res = await window.unwalldbApi.mongoDocuments.find({
          sessionId,
          database,
          collection,
          filter: next.filter,
          sort: next.sort,
          skip: next.page * PAGE_SIZE,
          limit: PAGE_SIZE,
        });
        if (request !== requestRef.current) return;
        setQueryError(res.success ? null : res.error ?? 'Query failed');
        if (res.success) {
          setResult(res);
          setSelected(new Set());
        }
      } catch (err: any) {
        if (request === requestRef.current) setQueryError(err.message);
      } finally {
        if (request === requestRef.current) setIsLoading(false);
      }
    },
    [sessionId, database, collection]
  );

  useEffect(() => {
    void load(query);
  }, [query, load]);

  // Reload after an import into this collection, and on coming back to the tab; never under an edit
  const seenImportRef = useRef(importedTarget);
  useEffect(() => {
    if (!importedTarget || seenImportRef.current === importedTarget) return;
    seenImportRef.current = importedTarget;
    const isThis =
      importedTarget.sessionId === sessionId &&
      importedTarget.database === database &&
      importedTarget.table === collection;
    if (isThis && !draft) void load(query);
  }, [importedTarget, sessionId, database, collection, draft, load, query]);
  const wasActiveRef = useRef(isActive);
  useEffect(() => {
    const cameBack = isActive && !wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (cameBack && !draft) void load(query);
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Runs `action` once no unsaved text would be lost */
  const leaveDraft = (action: () => void) => {
    const run = () => {
      setDraft(null);
      setEditError(null);
      action();
    };
    if (isDirty) setPendingDiscard(() => run);
    else run();
  };

  const apply = () => {
    for (const [name, text] of [['Filter', filter], ['Sort', sort]] as const) {
      const problem = text.trim() ? isJsonObject(text) : null;
      if (problem) {
        setQueryError(`${name} is not valid JSON: ${problem}`);
        return;
      }
    }
    leaveDraft(() => setQuery({ filter, sort, page: 0 }));
  };

  const saveDraft = async (): Promise<boolean> => {
    if (!draft) return true;
    const problem = isJsonObject(draft.text);
    if (problem) {
      setEditError(`The document is not valid JSON: ${problem}`);
      return false;
    }
    const target = { sessionId, database, collection };
    try {
      const res =
        draft.id === null
          ? await window.unwalldbApi.mongoDocuments.insert({ ...target, text: draft.text })
          : await window.unwalldbApi.mongoDocuments.replace({ ...target, original: draft.original, text: draft.text });
      if (!res.success) {
        setEditError(res.error ?? 'Save failed');
        return false;
      }
    } catch (err: any) {
      setEditError(err.message);
      return false;
    }
    setDraft(null);
    setEditError(null);
    updateStatusBar({ statusMessage: `Saved the document to ${collection}` });
    await load(query);
    return true;
  };

  // The button, Ctrl+S and "Save" in the close prompt share one run, so a document is not added twice
  const save = (): Promise<boolean> => {
    if (saveInFlightRef.current) return saveInFlightRef.current;
    setIsSaving(true);
    saveInFlightRef.current = saveDraft().finally(() => {
      saveInFlightRef.current = null;
      setIsSaving(false);
    });
    return saveInFlightRef.current;
  };

  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => registerTabSaver(tab.id, () => saveRef.current()), [tab.id, registerTabSaver]);
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && isKey(e, 's')) {
        e.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive]);

  const deleteDocuments = async (ids: string[]) => {
    setPendingDelete(null);
    try {
      const res = await window.unwalldbApi.mongoDocuments.delete({ sessionId, database, collection, ids });
      if (!res.success) {
        setQueryError(res.error ?? 'Delete failed');
        return;
      }
      updateStatusBar({ statusMessage: `Deleted ${res.deleted} document(s) from ${collection}` });
      await load(query);
    } catch (err: any) {
      setQueryError(err.message);
    }
  };

  const edit = (next: Draft) => leaveDraft(() => setDraft(next));

  const editor = draft && (
    <div className="mongo-editor">
      <div className="mongo-hint">
        Wrappers keep the type: {'{"$numberLong": "5"}'} stays a Long, {'{"$oid": "…"}'} an ObjectId. A plain number is
        saved as Int32 (Long if too big) or Double (fraction). Above 9007199254740991 use $numberLong, or it is rounded.
      </div>
      {editError && (
        <div className="mongo-error" role="alert" data-testid="mongo-editor-error">
          {editError}
        </div>
      )}
      <textarea
        data-testid="mongo-editor"
        aria-label="Document JSON"
        spellCheck={false}
        autoFocus
        rows={Math.min(30, draft.text.split('\n').length + 1)}
        value={draft.text}
        disabled={isSaving}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
      />
      <div className="mongo-actions">
        <button type="button" className="dialog-btn-primary btn-xs" disabled={isSaving} onClick={() => void save()}>
          Save
        </button>
        <button
          type="button"
          className="dialog-btn-secondary btn-xs"
          disabled={isSaving}
          onClick={() => leaveDraft(() => {})}
        >
          Cancel
        </button>
      </div>
    </div>
  );

  const documents: MongoDocument[] = result?.documents ?? [];
  const first = query.page * PAGE_SIZE;

  return (
    <>
      <div className="mongo-bar">
        <input
          data-testid="mongo-filter"
          aria-label="Filter"
          placeholder='Filter, e.g. { "age": { "$gt": 30 } }'
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && apply()}
        />
        <input
          data-testid="mongo-sort"
          aria-label="Sort"
          className="mongo-sort"
          placeholder='Sort, e.g. { "age": -1 }'
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && apply()}
        />
        <button type="button" className="fluent-btn-subtle btn-xs" data-testid="mongo-apply" onClick={apply}>
          Apply
        </button>
        <button
          type="button"
          className="fluent-btn-subtle btn-xs"
          data-testid="mongo-add"
          disabled={readOnly}
          onClick={() => edit({ id: null, original: '{\n  \n}', text: '{\n  \n}' })}
        >
          <Plus size={13} /> Add
        </button>
        <button
          type="button"
          className="fluent-btn-subtle btn-xs"
          data-testid="mongo-delete-selected"
          disabled={readOnly || selected.size === 0 || draft !== null}
          onClick={() => setPendingDelete([...selected])}
        >
          <Trash2 size={13} /> Delete selected ({selected.size})
        </button>
        <button
          type="button"
          className="fluent-btn-subtle btn-xs"
          disabled={isLoading}
          onClick={() => leaveDraft(() => void load(query))}
        >
          <RefreshCw size={13} className={isLoading ? 'spin-icon' : ''} /> Refresh
        </button>
      </div>
      {queryError && (
        <div className="mongo-error" role="alert" data-testid="mongo-query-error">
          {queryError}
        </div>
      )}

      <div className="mongo-list">
        {draft?.id === null && <div className="mongo-card">{editor}</div>}
        {result && documents.length === 0 && <div className="mongo-empty">No documents.</div>}
        {documents.map((doc, index) => (
          <div key={doc.id || index} className="mongo-card" data-testid="mongo-doc">
            <div className="mongo-card-head">
              <input
                type="checkbox"
                aria-label={`Select ${doc.id}`}
                disabled={readOnly || !doc.id}
                checked={selected.has(doc.id)}
                onChange={() => {
                  const next = new Set(selected);
                  if (!next.delete(doc.id)) next.add(doc.id);
                  setSelected(next);
                }}
              />
              <span className="mongo-id">{doc.id ? leafText(JSON.parse(doc.id)) ?? doc.id : '(no _id)'}</span>
              <button
                type="button"
                className="fluent-btn-subtle btn-xs"
                disabled={readOnly || !doc.id}
                onClick={() => edit({ id: doc.id, original: doc.text, text: doc.text })}
              >
                Edit
              </button>
              <button
                type="button"
                className="fluent-btn-subtle btn-xs"
                disabled={readOnly || !doc.id || draft !== null}
                onClick={() => setPendingDelete([doc.id])}
              >
                Delete
              </button>
            </div>
            {doc.id && draft?.id === doc.id ? editor : <Fields text={doc.text} />}
          </div>
        ))}
        {/* the edited document can drop out of the page, e.g. after an import */}
        {draft && draft.id !== null && !documents.some((d) => d.id === draft.id) && (
          <div className="mongo-card">{editor}</div>
        )}
      </div>

      <div className="mongo-pages">
        <span>
          {result?.total === undefined
            ? ''
            : `${result.isEstimate ? '~' : ''}${result.total.toLocaleString()} documents`}
        </span>
        <button
          type="button"
          className="fluent-btn-icon-xs"
          title="Previous Page"
          disabled={query.page === 0 || isLoading}
          onClick={() => leaveDraft(() => setQuery({ ...query, page: query.page - 1 }))}
        >
          <ChevronLeft size={14} />
        </button>
        <span>{documents.length > 0 ? `${first + 1}-${first + documents.length}` : '0'}</span>
        <button
          type="button"
          className="fluent-btn-icon-xs"
          title="Next Page"
          disabled={!result?.hasMore || isLoading}
          onClick={() => leaveDraft(() => setQuery({ ...query, page: query.page + 1 }))}
        >
          <ChevronRight size={14} />
        </button>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          title="Delete documents"
          confirmLabel="Delete"
          onConfirm={() => void deleteDocuments(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        >
          Delete {pendingDelete.length} document(s) from <strong>{`${database}.${collection}`}</strong> on{' '}
          <strong>{tab.environment}</strong>? This cannot be undone.
        </ConfirmDialog>
      )}
      {pendingDiscard && (
        <ConfirmDialog
          title="Unsaved document"
          confirmLabel="Discard"
          onConfirm={() => {
            setPendingDiscard(null);
            pendingDiscard();
          }}
          onCancel={() => setPendingDiscard(null)}
        >
          Discard the unsaved changes to this document?
        </ConfirmDialog>
      )}
    </>
  );
};

/** A MongoDB collection tab: documents by default, or the table grid. Only one is mounted at a time. */
export const MongoCollectionView: React.FC<VirtualDataGridProps> = (props) => {
  const { tab } = props;
  const { setTabDirty, openTab } = useWorkspace();
  const [view, setView] = useState<'documents' | 'table'>('documents');
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const collection = (tab.data?.tableName as string) || tab.title;

  const show = (next: 'documents' | 'table') => {
    if (next === view) return;
    // either view marks the tab dirty while it holds something unsaved
    if (tab.isDirty) setConfirmSwitch(true);
    else setView(next);
  };

  return (
    <div className="mongo-view">
      <div className="mongo-bar" role="tablist">
        {(
          [
            ['documents', 'Documents', FileJson],
            ['table', 'Table', Table2],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            className={`fluent-btn-subtle btn-xs ${view === key ? 'active' : ''}`}
            data-testid={`mongo-view-${key}`}
            onClick={() => show(key)}
          >
            <Icon size={13} /> {label}
          </button>
        ))}
        <strong>{`${tab.database}.${collection}`}</strong>
        {view === 'documents' && (
          <button
            type="button"
            className="fluent-btn-subtle btn-xs"
            data-testid="mongo-new-query"
            onClick={() => {
              const sessionId = tab.sessionId || (tab.data?.sessionId as string);
              openTab({
                title: `Query @ ${collection}`,
                type: 'query',
                profileId: tab.profileId,
                sessionId,
                connectionId: sessionId,
                connectionName: tab.connectionName,
                database: tab.database,
                environment: tab.environment,
                data: {
                  sessionId,
                  database: tab.database,
                  dialect: 'mongodb',
                  sql: JSON.stringify({ find: collection, limit: 100 }),
                },
              });
            }}
          >
            <FileCode2 size={13} /> New Query
          </button>
        )}
      </div>

      {view === 'documents' ? (
        <DocumentList {...props} onDraftDirty={(dirty) => setTabDirty(tab.id, dirty)} />
      ) : (
        <VirtualDataGrid {...props} />
      )}

      {confirmSwitch && (
        <ConfirmDialog
          title="Unsaved changes"
          confirmLabel="Discard"
          onConfirm={() => {
            setConfirmSwitch(false);
            setTabDirty(tab.id, false);
            setView(view === 'documents' ? 'table' : 'documents');
          }}
          onCancel={() => setConfirmSwitch(false)}
        >
          Discard the unsaved changes and switch views?
        </ConfirmDialog>
      )}
    </div>
  );
};
