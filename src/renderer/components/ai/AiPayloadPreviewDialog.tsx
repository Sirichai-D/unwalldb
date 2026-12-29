import React from 'react';
import { DialogShell } from '../common/DialogShell';
import { AI_POLICY_LABEL } from './AiExternalAckModal';
import type { AiPayloadPreview } from '../../../shared/types/ai';

const chars = (n: number) => `${n.toLocaleString()} characters`;

/**
 * A rough token count: about 4 characters per token for English and SQL, about 2 for Thai and other
 * scripts. Real counts depend on the model's tokenizer.
 */
export function estimateTokens(text: string): number {
  const ascii = text.replace(/[^\x00-\x7f]/g, '').length;
  return Math.ceil(ascii / 4 + (text.length - ascii) / 2);
}

export const AiPayloadPreviewDialog: React.FC<{ preview: AiPayloadPreview; note?: string; onClose: () => void }> = ({
  preview,
  note,
  onClose,
}) => {
  const history = preview.historyMessages.map((m) => m.content).join('');
  const all = preview.systemPrompt + history + preview.userPrompt;
  return (
  <DialogShell
    isOpen
    size="lg"
    title="Payload preview"
    titleId="ai-preview-title"
    dataTestId="ai-preview-dialog"
    allowBackdropClose={false}
    onRequestClose={onClose}
    footer={
      <button type="button" className="ai-btn" onClick={onClose}>
        Close
      </button>
    }
  >
    <dl className="ai-facts">
      <dt>Provider</dt>
      <dd>{preview.providerName}</dd>
      <dt>Kind</dt>
      <dd>{preview.providerKind}</dd>
      <dt>Model</dt>
      <dd>{preview.model}</dd>
      <dt>Schema policy</dt>
      <dd>{AI_POLICY_LABEL[preview.effectivePolicy]}</dd>
      <dt>Attached tables</dt>
      <dd>{preview.attachedTables.join(', ') || 'None'}</dd>
      <dt>Size</dt>
      <dd data-testid="ai-preview-size">
        {chars(all.length)} · about {estimateTokens(all).toLocaleString()} tokens
      </dd>
    </dl>
    <h4 className="ai-preview-heading">System prompt ({chars(preview.systemPrompt.length)})</h4>
    <pre className="ai-pre">{preview.systemPrompt}</pre>
    {note && <p className="ai-muted">{note}</p>}
    {preview.historyMessages.length > 0 && (
      <>
        <h4 className="ai-preview-heading">Conversation history ({chars(history.length)})</h4>
        {preview.historyMessages.map((message, i) => (
          <pre key={i} className="ai-pre ai-history">
            {`${message.role}:\n${message.content}`}
          </pre>
        ))}
      </>
    )}
    <h4 className="ai-preview-heading">User prompt ({chars(preview.userPrompt.length)})</h4>
    <pre className="ai-pre">{preview.userPrompt}</pre>
    <p className="ai-preview-total" data-testid="ai-preview-total">
      In all: about {estimateTokens(all).toLocaleString()} tokens ({chars(all.length)})
    </p>
    <p className="ai-muted">
      Tokens are an estimate; the model&apos;s own count can differ. A local model drops what does not fit in its
      context window.
    </p>
  </DialogShell>
  );
};
