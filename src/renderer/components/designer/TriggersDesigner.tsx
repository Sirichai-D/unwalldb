import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Zap, Trash2, Pencil, Eye, Check } from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type { TriggerDefinition } from '../../../shared/types/server-objects';
import { ConfirmDialog } from '../common';

export interface TriggersDesignerProps {
  sessionId: string;
  database: string;
  tableName: string;
  dialect: DatabaseDialect;
  form: TriggerForm;
  /** The draft holds changes that are not applied */
  isDirty: boolean;
  onFormChange: React.Dispatch<React.SetStateAction<TriggerForm>>;
}

export interface TriggerDraft {
  name: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  bodySql: string;
}

/** The Create / Edit form, and what it held when last loaded or applied */
export interface TriggerForm {
  draft: TriggerDraft;
  saved: TriggerDraft;
}

export const NEW_TRIGGER: TriggerDraft = { name: '', timing: 'AFTER', event: 'INSERT', bodySql: '-- Enter trigger SQL body' };

interface TriggerRowItem {
  name: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  statement: string;
}

function escapeSqlLiteral(val: string): string {
  return val.replace(/'/g, "''");
}

function parseSqliteTriggerSql(sql: string): {
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  statement: string;
} {
  const upper = sql.toUpperCase();
  const timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF' = upper.includes('INSTEAD OF')
    ? 'INSTEAD OF'
    : upper.includes('BEFORE')
      ? 'BEFORE'
      : 'AFTER';
  const event: 'INSERT' | 'UPDATE' | 'DELETE' = upper.includes('DELETE')
    ? 'DELETE'
    : upper.includes('UPDATE')
      ? 'UPDATE'
      : 'INSERT';
  const beginIdx = upper.indexOf('BEGIN');
  const statement = beginIdx >= 0 ? sql.slice(beginIdx) : sql;
  return { timing, event, statement };
}

export const TriggersDesigner: React.FC<TriggersDesignerProps> = ({
  sessionId,
  database,
  tableName,
  dialect,
  form,
  isDirty,
  onFormChange,
}) => {
  const [triggers, setTriggers] = useState<TriggerRowItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  // The trigger to edit, while asking about the unsaved draft it would replace
  const [pendingEdit, setPendingEdit] = useState<TriggerDraft | null>(null);

  // Create / Edit Trigger Form
  const { name: triggerName, timing, event, bodySql } = form.draft;
  const type = (change: Partial<TriggerDraft>) =>
    onFormChange((f) => ({ ...f, draft: { ...f.draft, ...change } }));
  const [ddlPreview, setDdlPreview] = useState('');

  const loadTriggers = useCallback(async () => {
    if (!sessionId || !tableName || !window.unwalldbApi?.query?.execute) {
      setTriggers([]);
      return;
    }

    setIsLoading(true);
    setStatus(null);
    try {
      const safeTable = escapeSqlLiteral(tableName);
      const safeDb = escapeSqlLiteral(database || '');
      let sql = '';

      if (dialect === 'mysql') {
        sql = safeDb
          ? `SELECT TRIGGER_NAME AS name, ACTION_TIMING AS timing, EVENT_MANIPULATION AS event, ACTION_STATEMENT AS statement FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = '${safeDb}' AND EVENT_OBJECT_TABLE = '${safeTable}';`
          : `SHOW TRIGGERS LIKE '${safeTable}';`;
      } else if (dialect === 'postgres') {
        const dotIdx = tableName.indexOf('.');
        const stripQuotes = (s: string) => s.trim().replace(/^"(.*)"$/, '$1');
        const pgSchema = dotIdx !== -1 ? stripQuotes(tableName.slice(0, dotIdx)) || 'public' : 'public';
        const pgTable = dotIdx !== -1 ? stripQuotes(tableName.slice(dotIdx + 1)) : stripQuotes(tableName);
        const safeSchema = escapeSqlLiteral(pgSchema);
        const safePgTable = escapeSqlLiteral(pgTable);
        sql = `SELECT trigger_name AS name, action_timing AS timing, event_manipulation AS event, action_statement AS statement FROM information_schema.triggers WHERE event_object_schema = '${safeSchema}' AND event_object_table = '${safePgTable}';`;
      } else {
        sql = `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = '${safeTable}';`;
      }

      const res = await window.unwalldbApi.query.execute({
        sessionId,
        database: database || undefined,
        sql,
        limit: 200,
      });

      const rows = res?.results?.[0]?.rows || [];
      const parsed: TriggerRowItem[] = rows.map((row: Record<string, any>) => {
        if (dialect === 'sqlite') {
          const info = parseSqliteTriggerSql(String(row.sql || ''));
          return {
            name: String(row.name || ''),
            timing: info.timing,
            event: info.event,
            statement: info.statement,
          };
        }
        const rawTiming = String(row.timing ?? row.Timing ?? 'AFTER').toUpperCase();
        const rawEvent = String(row.event ?? row.Event ?? 'INSERT').toUpperCase();
        return {
          name: String(row.name ?? row.Trigger ?? ''),
          timing:
            rawTiming === 'BEFORE' || rawTiming === 'INSTEAD OF' ? rawTiming : 'AFTER',
          event:
            rawEvent === 'UPDATE' || rawEvent === 'DELETE' ? rawEvent : 'INSERT',
          statement: String(row.statement ?? row.Statement ?? ''),
        };
      });

      setTriggers(parsed.filter((t) => Boolean(t.name)));
    } catch (err: any) {
      setStatus({
        text: err?.message || 'Failed to load triggers',
        type: 'error',
      });
    } finally {
      setIsLoading(false);
    }
  }, [sessionId, database, tableName, dialect]);

  useEffect(() => {
    void loadTriggers();
  }, [loadTriggers]);

  const buildDefinition = (): TriggerDefinition => ({
    name: triggerName.trim(),
    tableName,
    database: database || undefined,
    timing,
    event,
    bodySql,
  });

  const edit = (draft: TriggerDraft) => {
    onFormChange({ draft, saved: draft });
    setPendingEdit(null);
  };

  const handlePreviewDDL = async () => {
    if (!triggerName.trim()) {
      setStatus({ text: 'Trigger name is required.', type: 'error' });
      return;
    }
    if (!window.unwalldbApi?.objects?.generateTriggerDDL) {
      setStatus({ text: 'Objects DDL API is not available.', type: 'error' });
      return;
    }
    setIsBusy(true);
    setStatus(null);
    try {
      const res = await window.unwalldbApi.objects.generateTriggerDDL(dialect, buildDefinition());
      if (res.success) {
        setDdlPreview(res.sql);
      } else {
        setStatus({ text: res.error || 'Failed to generate trigger DDL', type: 'error' });
      }
    } catch (err: any) {
      setStatus({ text: err?.message || 'Failed to generate trigger DDL', type: 'error' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyTrigger = async () => {
    if (!triggerName.trim()) {
      setStatus({ text: 'Trigger name is required.', type: 'error' });
      return;
    }
    if (!window.unwalldbApi?.objects?.applyTrigger) {
      setStatus({ text: 'Objects Apply API is not available.', type: 'error' });
      return;
    }
    setIsBusy(true);
    setStatus(null);
    const applied = form.draft;
    try {
      const res = await window.unwalldbApi.objects.applyTrigger(sessionId, buildDefinition());
      if (res.success) {
        onFormChange((f) => ({ ...f, saved: applied }));
        setDdlPreview(res.sqlExecuted);
        setStatus({ text: `Trigger "${triggerName.trim()}" applied successfully.`, type: 'success' });
        await loadTriggers();
      } else {
        setStatus({ text: res.error || 'Failed to apply trigger', type: 'error' });
      }
    } catch (err: any) {
      setStatus({ text: err?.message || 'Failed to apply trigger', type: 'error' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmDelete = async (name: string) => {
    if (!window.unwalldbApi?.objects?.dropObject) {
      setStatus({ text: 'Objects Drop API is not available.', type: 'error' });
      return;
    }
    setIsBusy(true);
    setStatus(null);
    try {
      const res = await window.unwalldbApi.objects.dropObject(
        sessionId,
        'trigger',
        name,
        database || undefined
      );
      if (res.success) {
        setConfirmDeleteName(null);
        setStatus({ text: `Trigger "${name}" dropped.`, type: 'success' });
        await loadTriggers();
      } else {
        setStatus({ text: res.error || 'Failed to drop trigger', type: 'error' });
      }
    } catch (err: any) {
      setStatus({ text: err?.message || 'Failed to drop trigger', type: 'error' });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="designer-triggers-panel" data-testid="designer-triggers-panel">
      <div className="designer-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Zap size={15} color="#f59e0b" />
          <strong>Triggers on {tableName}</strong>
          <span className="designer-dialect-badge">{triggers.length}</span>
        </div>
        <button
          type="button"
          className="designer-btn designer-btn-secondary"
          data-testid="designer-trigger-refresh-btn"
          disabled={isLoading || isBusy}
          onClick={() => void loadTriggers()}
        >
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {status && (
        <div
          className={`designer-status-msg ${
            status.type === 'success' ? 'designer-status-success' : 'designer-status-error'
          }`}
          data-testid="designer-trigger-status"
        >
          {status.text}
        </div>
      )}

      {/* Existing Triggers Table */}
      <div className="designer-grid-wrapper" style={{ maxHeight: 200 }}>
        <table className="designer-grid" data-testid="designer-triggers-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Timing</th>
              <th>Event</th>
              <th>Statement</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {triggers.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: 14, opacity: 0.75 }}>
                  {isLoading ? 'Loading triggers...' : `No triggers found for ${tableName}`}
                </td>
              </tr>
            ) : (
              triggers.map((trig) => (
                <tr key={trig.name} data-testid={`designer-trigger-row-${trig.name}`}>
                  <td>
                    <strong>{trig.name}</strong>
                  </td>
                  <td>{trig.timing}</td>
                  <td>{trig.event}</td>
                  <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {trig.statement}
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button
                        type="button"
                        className="designer-btn designer-btn-secondary"
                        data-testid={`designer-trigger-edit-${trig.name}`}
                        onClick={() => {
                          const loaded = {
                            name: trig.name,
                            timing: trig.timing,
                            event: trig.event,
                            bodySql: trig.statement,
                          };
                          if (isDirty) setPendingEdit(loaded);
                          else edit(loaded);
                        }}
                      >
                        <Pencil size={12} /> Edit
                      </button>
                      {confirmDeleteName === trig.name ? (
                        <>
                          <button
                            type="button"
                            className="designer-btn designer-btn-danger"
                            data-testid={`designer-trigger-confirm-delete-${trig.name}`}
                            disabled={isBusy}
                            onClick={() => void handleConfirmDelete(trig.name)}
                          >
                            <Check size={12} /> Confirm
                          </button>
                          <button
                            type="button"
                            className="designer-btn designer-btn-secondary"
                            onClick={() => setConfirmDeleteName(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="designer-btn designer-btn-secondary"
                          data-testid={`designer-trigger-delete-${trig.name}`}
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteName(trig.name)}
                        >
                          <Trash2 size={12} /> Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Create / Edit Trigger Form */}
      <div className="designer-trigger-card">
        <strong>Create / Edit Trigger</strong>
        <div className="designer-trigger-form-grid">
          <label className="designer-trigger-field">
            Trigger Name
            <input
              type="text"
              className="designer-trigger-input"
              data-testid="designer-trigger-name"
              placeholder={`trg_${tableName}_audit`}
              value={triggerName}
              onChange={(e) => type({ name: e.target.value })}
            />
          </label>

          <label className="designer-trigger-field">
            Timing
            <select
              className="designer-trigger-select"
              data-testid="designer-trigger-timing"
              value={timing}
              onChange={(e) => type({ timing: e.target.value as TriggerDraft['timing'] })}
            >
              <option value="BEFORE">BEFORE</option>
              <option value="AFTER">AFTER</option>
              <option value="INSTEAD OF">INSTEAD OF</option>
            </select>
          </label>

          <label className="designer-trigger-field">
            Event
            <select
              className="designer-trigger-select"
              data-testid="designer-trigger-event"
              value={event}
              onChange={(e) => type({ event: e.target.value as TriggerDraft['event'] })}
            >
              <option value="INSERT">INSERT</option>
              <option value="UPDATE">UPDATE</option>
              <option value="DELETE">DELETE</option>
            </select>
          </label>
        </div>

        <label className="designer-trigger-field">
          Trigger Body SQL
          <textarea
            className="designer-trigger-textarea"
            data-testid="designer-trigger-body"
            value={bodySql}
            onChange={(e) => type({ bodySql: e.target.value })}
          />
        </label>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="designer-btn designer-btn-secondary"
            data-testid="designer-trigger-preview-btn"
            disabled={isBusy}
            onClick={() => void handlePreviewDDL()}
          >
            <Eye size={13} /> Preview DDL
          </button>
          <button
            type="button"
            className="designer-btn designer-btn-primary"
            data-testid="designer-trigger-apply-btn"
            disabled={isBusy}
            onClick={() => void handleApplyTrigger()}
          >
            <Zap size={13} /> Apply Trigger
          </button>
        </div>

        {ddlPreview && (
          <pre className="designer-sql-viewer" data-testid="designer-trigger-ddl-preview">
            {ddlPreview}
          </pre>
        )}
      </div>

      {pendingEdit && (
        <ConfirmDialog
          title="Discard unsaved trigger changes?"
          confirmLabel="Discard and edit"
          onConfirm={() => edit(pendingEdit)}
          onCancel={() => setPendingEdit(null)}
        >
          The changes to {triggerName.trim() ? `trigger "${triggerName.trim()}"` : 'the new trigger'} are not applied. Editing
          &quot;{pendingEdit.name}&quot; replaces them.
        </ConfirmDialog>
      )}
    </div>
  );
};
