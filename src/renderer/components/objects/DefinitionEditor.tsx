import React, { useEffect, useState } from 'react';
import type { ObjectDefinition, ObjectDefinitionKind } from '../../../shared/types/server-objects';
import { useConnection } from '../../contexts/ConnectionContext';
import { ConfirmDialog } from '../common';

interface DefinitionEditorProps {
  sessionId: string;
  database?: string;
  kind: ObjectDefinitionKind;
  name: string;
}

const labelOf = (d: ObjectDefinition) =>
  `${d.type} ${d.schema ? `${d.schema}.` : ''}${d.name}${d.identity !== undefined ? `(${d.identity})` : ''}${
    d.table ? ` on ${d.table}` : ''
  }`;

export function useIsProduction(sessionId: string): boolean {
  let connection: ReturnType<typeof useConnection> | null = null;
  try {
    connection = useConnection();
  } catch {
    // rendered without a ConnectionProvider
  }
  const session = connection?.activeSessions.get(sessionId);
  const environment = connection?.profiles.find((p) => p.id === session?.profileId)?.environment as string | undefined;
  return environment === 'production' || environment === 'prod';
}

/** The CREATE statement of an existing object: saving replaces the object with this text */
export const DefinitionEditor: React.FC<DefinitionEditorProps> = ({ sessionId, database, kind, name }) => {
  const [definitions, setDefinitions] = useState<ObjectDefinition[]>([]);
  const [index, setIndex] = useState(0);
  // typed text is kept per object, so picking another one does not lose it
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; confirmed: boolean } | null>(null);
  const isProduction = useIsProduction(sessionId);
  const current = definitions[index];
  const sql = drafts[index] ?? current?.ddl ?? '';

  const load = async (show: number) => {
    const res = await window.unwalldbApi.objects.getObjectDefinitions(sessionId, kind, name, database || undefined);
    if (!res.success) {
      setMessage({ type: 'error', text: res.error || 'The code could not be read.' });
      return;
    }
    const at = show < res.definitions.length ? show : 0;
    setDefinitions(res.definitions);
    setIndex(at);
    setDrafts({});
  };

  useEffect(() => {
    void load(0)
      .catch((err) => setMessage({ type: 'error', text: err?.message || String(err) }))
      .finally(() => setBusy(false));
  }, []);

  const save = async (confirmed: boolean) => {
    setConfirm(null);
    setBusy(true);
    setMessage(null);
    try {
      const res = await window.unwalldbApi.objects.saveObjectDefinition(sessionId, current, sql, confirmed);
      if (res.confirmNeeded) {
        setConfirm({ text: res.confirmNeeded, confirmed: true });
      } else if (res.success) {
        setMessage({ type: 'success', text: `Saved in ${res.executionTimeMs}ms.` });
        // shows what the server kept
        const after = await window.unwalldbApi.objects.getObjectDefinitions(sessionId, kind, name, database || undefined);
        if (after.success) {
          const at = index < after.definitions.length ? index : 0;
          if (after.definitions.length > definitions.length) {
            setMessage({
              type: 'error',
              text: 'Saved as a new overload: the argument types changed, so the original still exists too.',
            });
          }
          setDefinitions(after.definitions);
          setIndex(at);
          setDrafts({});
        }
      } else {
        setMessage({ type: 'error', text: res.error || 'Saving failed.' });
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="obj-form-grid" data-testid="obj-definition-panel">
      {message && (
        <div className={`obj-result-banner ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}
      {definitions.length > 1 && (
        <div className="obj-field">
          <label htmlFor="obj-definition-pick">Which one</label>
          <select
            id="obj-definition-pick"
            className="obj-select"
            value={index}
            data-testid="obj-definition-select"
            onChange={(e) => {
              setIndex(Number(e.target.value));
              setMessage(null);
            }}
          >
            {definitions.map((d, i) => (
              <option key={labelOf(d)} value={i}>
                {labelOf(d)}
              </option>
            ))}
          </select>
        </div>
      )}
      {current && (
        <>
          <div className="obj-field">
            <label htmlFor="obj-definition-sql">Definition of {labelOf(current)}</label>
            <textarea
              id="obj-definition-sql"
              className="obj-textarea"
              rows={18}
              spellCheck={false}
              value={sql}
              onChange={(e) => setDrafts({ ...drafts, [index]: e.target.value })}
              data-testid="obj-definition-input"
            />
          </div>
          <div className="obj-actions-row">
            <button
              type="button"
              className="obj-btn obj-btn-primary"
              disabled={busy || !sql.trim()}
              data-testid="obj-definition-save-btn"
              onClick={() =>
                isProduction
                  ? setConfirm({ text: `Replace ${labelOf(current)} on a PRODUCTION connection?`, confirmed: false })
                  : void save(false)
              }
            >
              Save
            </button>
          </div>
        </>
      )}
      {confirm && (
        <ConfirmDialog
          title="Replace object"
          confirmLabel="Replace"
          onConfirm={() => void save(confirm.confirmed)}
          onCancel={() => setConfirm(null)}
        >
          {confirm.text}
        </ConfirmDialog>
      )}
    </div>
  );
};
