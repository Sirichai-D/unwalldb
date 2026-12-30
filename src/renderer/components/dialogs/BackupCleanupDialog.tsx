import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DialogShell } from '../common/DialogShell';
import { bareObjectName, quoteObjectName } from '../../../shared/sql/object-name';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type { DatabaseObjectSummary } from '../../../shared/types/table';
import './BackupCleanupDialog.css';

export interface BackupCleanupDialogProps {
  sessionId: string;
  database: string;
  profile: { name: string; dialect: DatabaseDialect; environment?: string };
  onClose(): void;
  /** After at least one table was dropped: the sidebar reloads the database's objects */
  onDropped(): void;
}

/** The name the pre-flight check gives a backup: <table>_bak_YYYYMMDD_HHMMSS[_n] */
const BACKUP_NAME = /_bak_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:_\d+)?$/;

interface Backup {
  object: DatabaseObjectSummary;
  /** As listed: `schema.name` outside public on PostgreSQL */
  label: string;
  /** YYYY-MM-DD HH:MM:SS, also the sort key */
  taken: string;
}

function backupsOf(objects: DatabaseObjectSummary[], dialect: string): Backup[] {
  const found: Backup[] = [];
  for (const object of objects) {
    if (object.kind !== 'table') continue;
    const m = BACKUP_NAME.exec(bareObjectName(dialect, object.name, object.schema));
    if (m) found.push({ object, label: object.name, taken: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` });
  }
  return found.sort((a, b) => a.taken.localeCompare(b.taken) || a.label.localeCompare(b.label));
}

export const BackupCleanupDialog: React.FC<BackupCleanupDialogProps> = ({ sessionId, database, profile, onClose, onDropped }) => {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancelRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      const objects = (await window.unwalldbApi.table?.listObjects?.(sessionId, database)) ?? [];
      setBackups(backupsOf(objects, profile.dialect));
    } catch (err) {
      setBackups([]);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId, database, profile.dialect]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (label: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });

  const allOn = !!backups?.length && selected.size === backups.length;

  const dropSelected = async () => {
    if (!backups) return;
    setBusy(true);
    setError('');
    let dropped = 0;
    try {
      for (const { object, label } of backups.filter((b) => selected.has(b.label))) {
        const res = await window.unwalldbApi.query.execute({
          sessionId,
          database,
          sql: `DROP TABLE ${quoteObjectName(profile.dialect, object.name, object.schema)};`,
          // the confirmation step of this dialog is the production confirmation
          confirmedDangerous: true,
        });
        if (!res.success) {
          setError(`${label}: ${res.error || res.results?.find((r) => r.error)?.error || 'Drop failed'}`);
          break;
        }
        dropped++;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setConfirming(false);
      setSelected(new Set());
      if (dropped > 0) onDropped();
      await load();
      // the confirm button is gone; focus must stay in the dialog for Escape and Tab
      cancelRef.current?.focus();
    }
  };

  const count = selected.size;
  const env = profile.environment || 'no environment set';

  return (
    <DialogShell
      isOpen
      size="md"
      title="Clean up Backups"
      titleId="backup-cleanup-title"
      dataTestId="backup-cleanup-dialog"
      targetSummary={`${profile.name} · ${database}`}
      allowBackdropClose={false}
      isBusy={busy}
      initialFocusRef={cancelRef}
      onRequestClose={() => !busy && onClose()}
      footer={
        confirming ? (
          <>
            <button ref={cancelRef} type="button" className="bkc-btn" disabled={busy} onClick={() => setConfirming(false)}>
              Back
            </button>
            <button
              type="button"
              className="bkc-btn bkc-danger"
              data-testid="backup-cleanup-confirm-btn"
              disabled={busy}
              onClick={() => void dropSelected()}
            >
              {busy ? 'Dropping…' : `Drop ${count} Table${count === 1 ? '' : 's'}`}
            </button>
          </>
        ) : (
          <>
            <button ref={cancelRef} type="button" className="bkc-btn" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="bkc-btn bkc-danger"
              data-testid="backup-cleanup-drop"
              disabled={count === 0}
              onClick={() => setConfirming(true)}
            >
              Drop Selected{count ? ` (${count})` : ''}
            </button>
          </>
        )
      }
    >
      <div className="bkc">
        {confirming ? (
          <p data-testid="backup-cleanup-confirm">
            Permanently drop {count} table{count === 1 ? '' : 's'} from <strong>{database}</strong> on{' '}
            <strong>{profile.name}</strong> ({env})? This cannot be undone.
          </p>
        ) : backups === null ? (
          <p className="bkc-muted">Loading…</p>
        ) : backups.length === 0 ? (
          <p className="bkc-muted">No backup tables (name_bak_YYYYMMDD_HHMMSS) in {database}.</p>
        ) : (
          <>
            <p className="bkc-muted">Tables made by Pre-flight backups. Drop the ones you no longer need.</p>
            <table className="bkc-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      data-testid="backup-cleanup-all"
                      checked={allOn}
                      onChange={() => setSelected(allOn ? new Set() : new Set(backups.map((b) => b.label)))}
                    />
                  </th>
                  <th>Table</th>
                  <th>Taken</th>
                  <th className="bkc-num">Rows (estimate)</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.label} data-testid="backup-cleanup-row">
                    <td>
                      <input type="checkbox" aria-label={b.label} checked={selected.has(b.label)} onChange={() => toggle(b.label)} />
                    </td>
                    <td className="bkc-name">{b.label}</td>
                    <td>{b.taken}</td>
                    <td className="bkc-num">{b.object.estimatedRows?.toLocaleString('en-US') ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {error && (
          <p className="bkc-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </DialogShell>
  );
};
