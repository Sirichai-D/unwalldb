import React, { useEffect, useState } from 'react';
import type { ConnectionProfile, ConnectionTestResult } from '@shared/types/connection';
import { useConnection } from '../../../contexts/ConnectionContext';
import type { MissingSecret } from '@shared/types/connection-transfer';
import { ConnectionForm } from './ConnectionForm';
import './ConnectionDialog.css';

export interface ConnectionDialogProps {
  isOpen: boolean;
  profileToEdit?: ConnectionProfile;
  /** Opened by a Connect that lacks these */
  askFor?: MissingSecret[];
  onClose: () => void;
  onSuccess?: (profileId: string) => void | Promise<void>;
}

export const ConnectionDialog: React.FC<ConnectionDialogProps> = ({
  isOpen,
  profileToEdit,
  askFor,
  onClose,
  onSuccess,
}) => {
  const { profiles, saveProfile, deleteProfile, testConnection, connect } = useConnection();
  const [isSaving, setIsSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Escape = Cancel (which is disabled while saving)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSaving, onClose]);

  if (!isOpen) return null;

  const handleSave = async (profile: ConnectionProfile, password?: string) => {
    setIsSaving(true);
    setActionError(null);
    try {
      const id = await saveProfile(profile, password);
      await onSuccess?.(id);
      onClose();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to save connection profile.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAndConnect = async (profile: ConnectionProfile, password?: string) => {
    setIsSaving(true);
    setActionError(null);
    let createdNewId: string | null = null;
    try {
      const id = await saveProfile(profile, password);
      if (!profileToEdit?.id) {
        createdNewId = id;
      }
      // MongoDB: the saved password, as one in the host can have gone before the typed one
      await connect(id, profile.dialect === 'mongodb' ? undefined : password);
      await onSuccess?.(id);
      onClose();
    } catch (err: any) {
      if (createdNewId) {
        try {
          await deleteProfile(createdNewId);
        } catch {
          // ignore rollback error
        }
      }
      setActionError(
        err?.message ||
          (createdNewId
            ? 'Failed to connect. Connection profile was not added.'
            : 'Saved profile, but failed to connect.')
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleTest = async (
    profile: ConnectionProfile,
    password?: string
  ): Promise<ConnectionTestResult> => {
    return testConnection(profile, password);
  };

  return (
    <div
      className="connection-dialog-overlay"
      data-testid="connection-dialog-overlay"
    >
      <div
        className="connection-dialog-window"
        role="dialog"
        aria-modal="true"
        data-testid="connection-dialog"
      >
        <header className="connection-dialog-header">
          <h3>
            {askFor
              ? `${askFor.map((s) => (s === 'password' ? 'Password' : 'SSH password')).join(' and ')} needed to connect to ${profileToEdit?.name}`
              : profileToEdit?.id
                ? 'Edit Connection Profile'
                : 'New Connection Profile'}
          </h3>
          <button
            type="button"
            className="dialog-close-btn"
            onClick={onClose}
            aria-label="Close dialog"
            data-testid="btn-dialog-close"
          >
            ✕
          </button>
        </header>

        {actionError && (
          <div className="test-result-box error" style={{ margin: '0 20px 8px' }} data-testid="connection-save-error">
            <span className="result-icon">✕</span>
            <span className="result-text">{actionError}</span>
          </div>
        )}

        <ConnectionForm
          initialProfile={profileToEdit}
          existingProfiles={profiles}
          onSave={handleSave}
          onSaveAndConnect={handleSaveAndConnect}
          onTest={handleTest}
          onCancel={onClose}
          isSaving={isSaving}
          askFor={askFor}
        />
      </div>
    </div>
  );
};
