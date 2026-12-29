import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { useConnection, type ConnectionContextValue } from '../../contexts/ConnectionContext';

export type SyncScreen = 'Structure Sync' | 'Data Sync';

export interface BannerState {
  type: 'success' | 'error';
  message: string;
}

// How long a success message stays; an error stays until it is closed
export const BANNER_SUCCESS_MS = 6000;

/** The screen's last result. With `onClose` it has a close button, and a success closes by itself. */
export const StatusBanner: React.FC<{ banner: BannerState | null; onClose?: () => void }> = ({ banner, onClose }) => {
  useEffect(() => {
    if (!banner || banner.type !== 'success' || !onClose) return;
    const timer = window.setTimeout(onClose, BANNER_SUCCESS_MS);
    return () => window.clearTimeout(timer);
    // a new message starts its own time
  }, [banner]);
  if (!banner) return null;
  return (
    <div className={`p6-result-banner ${banner.type}${onClose ? ' p6-banner-closable' : ''}`} data-testid="p6-sync-status-banner">
      <span>{banner.message}</span>
      {onClose && (
        <button type="button" className="p6-banner-close" title="Close" aria-label="Close message" onClick={onClose} data-testid="p6-banner-close">
          <X size={14} />
        </button>
      )}
    </div>
  );
};

export function useOptionalConnection(): ConnectionContextValue | null {
  try {
    return useConnection();
  } catch {
    return null;
  }
}

/** Picks an open connection by name; without a connection list (e.g. outside the app shell) the id is typed */
export const SessionPicker: React.FC<{
  label: string;
  value: string;
  onChange: (sessionId: string) => void;
  connectionCtx: ConnectionContextValue | null;
  disabled?: boolean;
}> = ({ label, value, onChange, connectionCtx, disabled }) => {
  const sessions = connectionCtx ? [...connectionCtx.activeSessions.values()] : [];
  const id = `sync-${label.toLowerCase().replace(/\s+/g, '-')}`;
  const nameOf = (sid: string) => {
    const info = connectionCtx?.activeSessions.get(sid);
    const prof = info ? connectionCtx?.profiles.find((p) => p.id === info.profileId) : undefined;
    return prof ? `${prof.name} (${prof.dialect})` : sid;
  };
  return (
    <div className="p6-field">
      <label htmlFor={id}>{label}</label>
      {sessions.length > 0 ? (
        <select id={id} className="p6-input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {!sessions.some((x) => x.sessionId === value) && value && <option value={value}>{nameOf(value)}</option>}
          {sessions.map((x) => (
            <option key={x.sessionId} value={x.sessionId}>
              {nameOf(x.sessionId)}
            </option>
          ))}
        </select>
      ) : (
        <input id={id} className="p6-input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  );
};
