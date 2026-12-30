import React, { useEffect, useState } from 'react';
import type { DuplicateAction, ImportPreviewEntry } from '@shared/types/connection-transfer';
import { useConnection } from '../../contexts/ConnectionContext';
import { DialogShell } from '../common';
import '../dump-transfer/dump-transfer.css';

const FILTERS = [
  { name: 'UnwallDB connections (*.json)', extensions: ['json'] },
  { name: 'All Files (*.*)', extensions: ['*'] },
];

interface Row {
  key: string;
  label: string;
  detail: string;
}

export type ConnectionTransferRequest = { mode: 'export' } | { mode: 'import'; file: string };

/** Asks for the file to import. Done by the caller: an effect here would ask twice under StrictMode */
export async function pickImportFile(): Promise<ConnectionTransferRequest | null> {
  const picked = await window.unwalldbApi.dialog.pickOpenFile({ title: 'Import Connections', filters: FILTERS });
  return picked.canceled || !picked.filePath ? null : { mode: 'import', file: picked.filePath };
}

export interface ConnectionTransferModalProps {
  request: ConnectionTransferRequest;
  onClose: () => void;
}

export const ConnectionTransferModal: React.FC<ConnectionTransferModalProps> = ({ request, onClose }) => {
  const { mode } = request;
  const file = request.mode === 'import' ? request.file : '';
  const { profiles, loadProfiles } = useConnection();
  const [entries, setEntries] = useState<ImportPreviewEntry[]>([]);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [onDuplicate, setOnDuplicate] = useState<DuplicateAction>('skip');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');

  useEffect(() => {
    if (!file) return;
    window.unwalldbApi.connection
      .previewImport(file)
      .then(setEntries)
      .catch((err: any) => setError(err?.message || 'The file cannot be imported'));
  }, [file]);

  const rows: Row[] =
    mode === 'export'
      ? profiles.map((p) => ({ key: p.id, label: p.name, detail: p.dialect }))
      : entries.map((e, i) => ({
          key: String(i),
          label: e.name,
          detail: [e.dialect, e.host, e.duplicate && 'name already used'].filter(Boolean).join(' · '),
        }));
  const ticked = rows.filter((r) => !unticked.has(r.key)).map((r) => r.key);

  const toggle = (key: string) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const run = async () => {
    setError('');
    setBusy(true);
    try {
      if (mode === 'export') {
        const picked = await window.unwalldbApi.dialog.pickSaveFile({
          title: 'Export Connections',
          defaultPath: 'unwalldb-connections.json',
          filters: FILTERS,
        });
        if (picked.canceled || !picked.filePath) return;
        const { count } = await window.unwalldbApi.connection.exportProfiles(ticked, picked.filePath);
        setResult(`Exported ${count} connection(s). The file holds no passwords.`);
      } else {
        const { imported, skipped } = await window.unwalldbApi.connection.importProfiles(file, ticked.map(Number), onDuplicate);
        await loadProfiles();
        setResult(`Imported ${imported} connection(s), skipped ${skipped}. Passwords are asked on first connect.`);
      }
    } catch (err: any) {
      setError(err?.message || `${mode === 'export' ? 'Export' : 'Import'} failed`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogShell
      isOpen
      title={mode === 'export' ? 'Export Connections' : 'Import Connections'}
      titleId="conn-transfer-title"
      isBusy={busy}
      onRequestClose={onClose}
      dataTestId="conn-transfer-modal"
      footer={
        <>
          <button type="button" className="dt-btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            type="button"
            className="dt-btn dt-btn-primary"
            onClick={() => void run()}
            disabled={busy || Boolean(result) || ticked.length === 0}
            data-testid="conn-transfer-run"
          >
            {mode === 'export' ? 'Export...' : 'Import'}
          </button>
        </>
      }
    >
      <div className="dt-mapping-list dt-mapping-list-tall">
        {rows.map((row) => (
          <label key={row.key} className="dt-mapping-row">
            <input
              type="checkbox"
              checked={!unticked.has(row.key)}
              onChange={() => toggle(row.key)}
              data-testid={`conn-transfer-item-${row.key}`}
            />
            <span>{row.label}</span>
            <span className="dt-hint">{row.detail}</span>
          </label>
        ))}
      </div>
      {entries.some((e) => e.duplicate) && (
        <div className="dt-field">
          <span>When a name is already used</span>
          <label className="dt-checkbox-row">
            <input type="radio" checked={onDuplicate === 'skip'} onChange={() => setOnDuplicate('skip')} />
            Skip it
          </label>
          <label className="dt-checkbox-row">
            <input
              type="radio"
              checked={onDuplicate === 'rename'}
              onChange={() => setOnDuplicate('rename')}
              data-testid="conn-transfer-rename"
            />
            Import under a new name, such as &quot;name (2)&quot;
          </label>
        </div>
      )}
      {error && (
        <div className="dt-hint" role="alert" data-testid="conn-transfer-error">
          {error}
        </div>
      )}
      {result && (
        <div className="dt-hint" role="status" data-testid="conn-transfer-result">
          {result}
        </div>
      )}
    </DialogShell>
  );
};
