import React from 'react';
import { DialogShell } from '../common/DialogShell';
import type { AiPayloadPreview, AiSchemaPolicy } from '../../../shared/types/ai';

export const AI_POLICY_LABEL: Record<AiSchemaPolicy, string> = {
  'sql-only': 'SQL only (no schema)',
  'selected-only': 'Selected tables only',
  'referenced-and-selected': 'Referenced + selected tables',
  'all-names-local': 'All table names (local / internal only)',
};

export const AiExternalAckModal: React.FC<{
  preview: AiPayloadPreview;
  onContinue: () => void;
  onCancel: () => void;
}> = ({ preview, onContinue, onCancel }) => (
  <DialogShell
    isOpen
    size="sm"
    title="Send to an external provider?"
    titleId="ai-ack-title"
    descriptionId="ai-ack-text"
    dataTestId="ai-ack"
    allowBackdropClose={false}
    onRequestClose={onCancel}
    footer={
      <>
        <button type="button" className="ai-btn" data-testid="ai-ack-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ai-btn ai-btn-primary" data-testid="ai-ack-continue" onClick={onContinue}>
          Continue
        </button>
      </>
    }
  >
    <dl className="ai-facts">
      <dt>Provider</dt>
      <dd>{preview.providerName}</dd>
      <dt>Model</dt>
      <dd>{preview.model}</dd>
      <dt>Schema policy</dt>
      <dd>{AI_POLICY_LABEL[preview.effectivePolicy]}</dd>
    </dl>
    <p id="ai-ack-text">
      SQL queries and selected schema metadata will be sent to an external provider. Row data and credentials are never
      sent.
    </p>
  </DialogShell>
);
