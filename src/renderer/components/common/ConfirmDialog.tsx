import React, { useRef } from 'react';
import { useConnection } from '../../contexts/ConnectionContext';
import { DialogShell } from './DialogShell';

export interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  children: React.ReactNode;
}

/** A yes/no question for actions that cannot be undone. Focus starts on Cancel. */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ title, confirmLabel, onConfirm, onCancel, children }) => {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <DialogShell
      isOpen
      size="sm"
      title={title}
      titleId="confirm-dialog-title"
      dataTestId="confirm-dialog"
      initialFocusRef={cancelRef}
      onRequestClose={onCancel}
      footer={
        <>
          <button ref={cancelRef} type="button" className="dialog-btn-secondary" data-testid="confirm-dialog-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="dialog-btn-danger" data-testid="confirm-dialog-ok" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </DialogShell>
  );
};

/** "name (environment)" of an open session, or the session id when it is not known */
export function useSessionLabel(): (sessionId: string) => string {
  let connection: ReturnType<typeof useConnection> | null = null;
  try {
    connection = useConnection();
  } catch {
    // rendered without a ConnectionProvider
  }
  return (sessionId) => {
    const session = connection?.activeSessions.get(sessionId);
    const profile = session && connection?.profiles.find((p) => p.id === session.profileId);
    return profile ? `${profile.name} (${profile.environment || 'no environment set'})` : sessionId;
  };
}
