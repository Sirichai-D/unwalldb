import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DialogShell } from '../common/DialogShell';
import { AiExternalAckModal } from './AiExternalAckModal';
import { activeProvider, runAiRequest } from './ai-request';
import type { PreflightResult } from '../query/preflight-check';
import type { AiConfigSnapshot, AiPayloadPreview, AiQueryResponse } from '../../../shared/types/ai';
import './ai-assistant.css';
import './ai-preflight.css';

export interface AiPreflightModalProps {
  result: PreflightResult;
  environment: 'dev' | 'staging' | 'prod';
  /** null = AI toggle off: no Deep Review section at all */
  ai: { sessionId: string; database?: string; selectedTables: string[] } | null;
  /** Opened by the toolbar button: with no findings it offers only Close */
  manual: boolean;
  cancelRef?: React.RefObject<HTMLButtonElement | null>;
  onCancel(): void;
  /** The backup text as edited in the box */
  onInsertBackup(script: string): void;
  onProceed(): void;
}

const MAX_TABLES = 10;

interface Job {
  requestId: string;
  /** Answers the external-provider question while it is open */
  answerAck?: (accepted: boolean) => void;
}

type Review =
  | { status: 'waiting' | 'stopped' }
  | { status: 'error'; error: string }
  | { status: 'done'; response: AiQueryResponse };

const copy = (text: string) => void navigator.clipboard?.writeText(text);

export const AiPreflightModal: React.FC<AiPreflightModalProps> = (props) => {
  const { result, environment, ai, manual } = props;
  const [config, setConfig] = useState<AiConfigSnapshot | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [ack, setAck] = useState<AiPayloadPreview | null>(null);
  const [backup, setBackup] = useState(result.backupSql);
  const jobRef = useRef<Job | null>(null);
  const ownCancelRef = useRef<HTMLButtonElement>(null);
  const cancelRef = props.cancelRef ?? ownCancelRef;

  const nothingFound = manual && result.findings.length === 0;
  const aiOn = ai !== null && result.findings.length > 0;

  useEffect(() => {
    if (!aiOn) return;
    let live = true;
    // A config that cannot be read only hides Deep Review
    window.unwalldbApi.ai.getConfig().then(
      (next) => live && setConfig(next),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [aiOn]);

  /** Ends the running request, whether or not it has been sent yet */
  const stop = useCallback(() => {
    const job = jobRef.current;
    if (!job) return;
    jobRef.current = null;
    job.answerAck?.(false);
    setReview({ status: 'stopped' });
    void window.unwalldbApi.ai.cancelRequest(job.requestId).catch(() => {});
  }, []);

  // A change of target, AI going off and unmounting all end what is in progress
  useEffect(
    () => () => {
      stop();
      setReview(null);
    },
    [ai?.sessionId, ai?.database, aiOn, stop],
  );

  const deepReview = async () => {
    if (!ai || jobRef.current) return;
    const job: Job = { requestId: crypto.randomUUID() };
    jobRef.current = job;
    setReview({ status: 'waiting' });
    const sql = result.findings.map((f) => f.statement).join(';\n');

    const outcome = await runAiRequest(
      {
        mode: 'preflight-review',
        sql,
        currentSql: sql,
        sessionId: ai.sessionId,
        database: ai.database,
        selectedTables: ai.selectedTables.slice(0, MAX_TABLES),
      },
      {
        requestId: job.requestId,
        isStale: () => jobRef.current !== job,
        onConfig: setConfig,
        acknowledge: (preview) =>
          new Promise<boolean>((resolve) => {
            job.answerAck = (accepted) => {
              job.answerAck = undefined;
              setAck(null);
              resolve(accepted);
            };
            setAck(preview);
          }),
      },
    );
    if (outcome.kind === 'stale') return;
    jobRef.current = null;
    if (outcome.kind === 'done') setReview({ status: 'done', response: outcome.response });
    else if (outcome.kind === 'error') setReview({ status: 'error', error: outcome.error });
    else setReview(outcome.kind === 'cancelled' ? { status: 'stopped' } : null);
  };

  const close = (then: () => void) => {
    stop();
    then();
  };
  const cancel = () => close(props.onCancel);

  const response = review?.status === 'done' ? review.response : undefined;
  // A review keeps its section: its error is shown there, and focus is on its button
  const showReview = aiOn && config !== null && (review !== null || activeProvider(config) !== undefined);

  return (
    <>
      <DialogShell
        isOpen
        size="md"
        title="Pre-flight Safety Check"
        titleId="ai-preflight-title"
        dataTestId="safety-guardrail-modal"
        allowBackdropClose={false}
        onRequestClose={cancel}
        initialFocusRef={cancelRef}
        footer={
          <>
            <button ref={cancelRef} type="button" className="ai-btn" data-testid="guardrail-cancel-btn" onClick={cancel}>
              {nothingFound ? 'Close' : 'Cancel'}
            </button>
            {!nothingFound && result.backupSql && (
              <button
                type="button"
                className="ai-btn"
                data-testid="preflight-insert-backup"
                disabled={!backup.trim()}
                onClick={() => close(() => props.onInsertBackup(backup))}
              >
                Insert Backup Above
              </button>
            )}
            {!nothingFound && (
              <button
                type="button"
                className="ai-btn ai-pf-danger"
                data-testid="guardrail-confirm-btn"
                onClick={() => close(props.onProceed)}
              >
                Proceed &amp; Execute
              </button>
            )}
          </>
        }
      >
        <div className="ai-pf">
          <div className="ai-pf-badges">
            {result.riskLevel && (
              <span className={`ai-pf-badge ai-pf-risk-${result.riskLevel}`}>{result.riskLevel.toUpperCase()} RISK</span>
            )}
            <span className={`ai-pf-badge ai-pf-env-${environment}`}>{environment.toUpperCase()}</span>
          </div>

          {nothingFound && <p>No risky statements found.</p>}

          {result.findings.map((finding, i) => (
            <section key={i} className="ai-pf-finding">
              <pre className="ai-pre ai-pf-statement">{finding.statement}</pre>
              {finding.warnings.length > 0 && (
                <ul className="ai-suggestions">
                  {finding.warnings.map((warning, j) => (
                    <li key={j}>{warning}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          {result.lockAdvice && <p className="ai-pf-advice">{result.lockAdvice}</p>}

          {result.backupSql && (
            <section className="ai-pf-section">
              <div className="ai-pf-head">
                <h3>Backup script</h3>
                <button type="button" className="ai-btn" onClick={() => copy(backup)}>
                  Copy
                </button>
              </div>
              <p className="ai-muted">
                Run the backup on its own first (select it, Ctrl+Enter). Statements stop at the first error, so a failed
                backup stops the rest of the script.
              </p>
              <textarea
                className="ai-input ai-pf-backup"
                aria-label="Backup script"
                rows={6}
                spellCheck={false}
                value={backup}
                onChange={(e) => setBackup(e.target.value)}
              />
            </section>
          )}

          {showReview && (
            <section className="ai-pf-section">
              {/* One slot for both, so focus stays on the button (Escape needs focus inside the dialog) */}
              {review?.status === 'waiting' ? (
                <button type="button" className="ai-btn" data-testid="preflight-stop" onClick={stop}>
                  Stop
                </button>
              ) : (
                <button type="button" className="ai-btn" data-testid="preflight-deep-review" onClick={() => void deepReview()}>
                  Deep Review with AI
                </button>
              )}
              {review?.status === 'waiting' && <p className="ai-muted">Waiting for the answer…</p>}
              {review?.status === 'stopped' && <p className="ai-muted">Stopped</p>}
              {review?.status === 'error' && <p className="ai-pf-error">{review.error}</p>}
              {response?.explanation && <p className="ai-pf-text">{response.explanation}</p>}
              {!!response?.suggestions?.length && (
                <ul className="ai-suggestions">
                  {response.suggestions.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              )}
              {response?.sql && (
                <>
                  <div className="ai-pf-head">
                    <h3>Rollback script from AI</h3>
                    <button type="button" className="ai-btn" onClick={() => copy(response.sql!)}>
                      Copy
                    </button>
                  </div>
                  <pre className="ai-pre">{response.sql}</pre>
                </>
              )}
            </section>
          )}
        </div>
      </DialogShell>
      {/* A sibling, so its Escape and Tab never reach the dialog above */}
      {ack && (
        <AiExternalAckModal
          preview={ack}
          onContinue={() => jobRef.current?.answerAck?.(true)}
          onCancel={() => jobRef.current?.answerAck?.(false)}
        />
      )}
    </>
  );
};
