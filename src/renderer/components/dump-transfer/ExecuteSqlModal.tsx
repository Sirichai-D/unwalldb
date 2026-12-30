import React, { useState, useEffect, useRef } from 'react';
import { FolderOpen, Square, Download } from 'lucide-react';
import type { SqlBatchExecuteResult } from '../../../shared/types/dump-transfer';
import { DialogShell } from '../common';
import './dump-transfer.css';

export interface ExecuteSqlModalProps {
  isOpen: boolean;
  sessionId: string;
  database?: string;
  environment?: string;
  onClose: () => void;
  onSuccess?: (result: SqlBatchExecuteResult) => void;
}

const STEPS = [
  '1. Source',
  '2. Target & Options',
  '3. Review',
  '4. Progress & Result',
] as const;

export const ExecuteSqlModal: React.FC<ExecuteSqlModalProps> = ({
  isOpen,
  sessionId,
  database = '',
  environment = '',
  onClose,
  onSuccess,
}) => {
  const [step, setStep] = useState<number>(0);
  const [sourceMode, setSourceMode] = useState<'file' | 'paste'>('file');
  const [filePath, setFilePath] = useState<string>('');
  const [sqlContent, setSqlContent] = useState<string>('');
  const [continueOnError, setContinueOnError] = useState<boolean>(false);
  const [useTransaction, setUseTransaction] = useState<boolean>(true);
  const [prodConfirmed, setProdConfirmed] = useState<boolean>(false);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [progressMessage, setProgressMessage] = useState<string>('');
  const [controlMessage, setControlMessage] = useState<string | null>(null);
  const [result, setResult] = useState<SqlBatchExecuteResult | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setStep(0);
      setContinueOnError(false);
      setUseTransaction(true);
      setProdConfirmed(false);
      setControlMessage(null);
      setResult(null);
      setIsRunning(false);
      setProgressPercent(0);
      setProgressMessage('');
      activeJobIdRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !window.unwalldbApi?.onJobProgress) return;
    return window.unwalldbApi.onJobProgress((ev) => {
      if (ev.kind === 'exec-sql' && (!activeJobIdRef.current || ev.jobId === activeJobIdRef.current)) {
        setProgressPercent(ev.percent);
        if (ev.message) setProgressMessage(ev.message);
      }
    });
  }, [isOpen]);

  const isProd = environment.toLowerCase() === 'production' || environment.toLowerCase() === 'prod';
  const hasSource = sourceMode === 'file' ? filePath.trim().length > 0 : sqlContent.trim().length > 0;
  const effectiveSourceMode: 'file' | 'paste' =
    sqlContent.trim().length > 0 && filePath.trim().length === 0 ? 'paste' : sourceMode;

  const handleBrowseFile = async () => {
    if (isRunning || !window.unwalldbApi?.dialog?.pickOpenFile) return;
    const picked = await window.unwalldbApi.dialog.pickOpenFile({
      title: 'Select SQL Script File',
      filters: [
        { name: 'SQL Files (*.sql)', extensions: ['sql'] },
        { name: 'All Files (*.*)', extensions: ['*'] },
      ],
    });
    if (!picked.canceled && picked.filePath) {
      setSourceMode('file');
      setFilePath(picked.filePath);
      setSqlContent('');
    }
  };

  const handleStart = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!sessionId || isRunning || !window.unwalldbApi?.dumpTransfer?.executeSqlFile) return;

    const jobId = `exec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    activeJobIdRef.current = jobId;
    setIsRunning(true);
    setControlMessage(null);
    setResult(null);
    setStep(3);

    try {
      const res = await window.unwalldbApi.dumpTransfer.executeSqlFile({
        jobId,
        sessionId,
        database: database || undefined,
        filePath: effectiveSourceMode === 'file' ? filePath.trim() || undefined : undefined,
        sqlContent: effectiveSourceMode === 'paste' && sqlContent.trim() ? sqlContent : undefined,
        continueOnError,
        useTransaction,
      });
      setResult(res);
      if (res.success) {
        onSuccess?.(res);
      }
    } catch (err: any) {
      setResult({
        jobId,
        success: false,
        executedStatements: 0,
        succeededStatements: 0,
        failedStatements: 1,
        errors: [{ statementIndex: 0, sql: '', error: err?.message || String(err) }],
        elapsedMs: 0,
        error: err?.message || String(err),
      });
    } finally {
      activeJobIdRef.current = null;
      setIsRunning(false);
    }
  };

  const handleCancelJob = async () => {
    const jobId = activeJobIdRef.current;
    if (!jobId || !window.unwalldbApi?.dumpTransfer?.controlJob) return;
    const ctrl = await window.unwalldbApi.dumpTransfer.controlJob(jobId, 'cancel');
    setControlMessage(ctrl.applied ? 'Cancellation requested...' : `Job status: ${ctrl.status}`);
  };

  const boundedPreview =
    sqlContent.length > 2000 ? `${sqlContent.slice(0, 2000)}\n... (${sqlContent.length - 2000} more chars)` : sqlContent;

  return (
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Download size={16} />
          Execute SQL File / Script
        </span>
      }
      titleId="exec-modal-title"
      size="md"
      targetSummary={`Target: ${database || 'Active Connection'}${environment ? ` (${environment})` : ''}`}
      isBusy={isRunning}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isRunning) onClose();
      }}
      dataTestId="execute-sql-modal"
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 8 }}>
          <div>
            {step > 0 && step < 3 && (
              <button
                type="button"
                className="dt-btn"
                onClick={() => setStep((s) => Math.max(0, s - 1))}
                disabled={isRunning}
              >
                Back
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="dt-btn" onClick={onClose} disabled={isRunning}>
              Close
            </button>
            {step < 2 && (
              <button
                type="button"
                className="dt-btn dt-btn-primary"
                onClick={() => setStep((s) => s + 1)}
                disabled={isRunning || (step === 0 && !hasSource)}
                data-testid="exec-next-btn"
              >
                Next
              </button>
            )}
            <button
              type="button"
              className="dt-btn dt-btn-primary"
              data-testid="exec-start-btn"
              onClick={() => void handleStart()}
              disabled={!sessionId || isRunning || (isProd && !prodConfirmed)}
              style={step === 2 ? undefined : { display: 'none' }}
            >
              {isRunning ? 'Executing...' : 'Execute Batch'}
            </button>
          </div>
        </div>
      }
    >
      <div className="dt-stepper" role="tablist" aria-label="Execute SQL Steps">
        {STEPS.map((label, idx) => (
          <button
            key={label}
            type="button"
            className={`dt-step-pill ${step === idx ? 'active' : idx < step ? 'completed' : ''}`}
            onClick={() => !isRunning && idx < 3 && setStep(idx)}
            disabled={isRunning || (idx > 0 && !hasSource && !sqlContent.trim() && !filePath.trim())}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Step 1: Source */}
      <div className="dt-step-panel dt-form-grid" data-active={step === 0}>
        <div style={{ display: 'flex', gap: 12 }}>
          <label className="dt-checkbox-row">
            <input
              type="radio"
              name="exec-source-mode"
              checked={sourceMode === 'file'}
              disabled={isRunning}
              onChange={() => {
                setSourceMode('file');
                setSqlContent('');
              }}
            />
            SQL File
          </label>
          <label className="dt-checkbox-row">
            <input
              type="radio"
              name="exec-source-mode"
              checked={sourceMode === 'paste'}
              disabled={isRunning}
              onChange={() => {
                setSourceMode('paste');
                setFilePath('');
              }}
            />
            Paste SQL Script
          </label>
        </div>

        <div className="dt-field">
          <label htmlFor="exec-filepath-input">.sql File Path</label>
          <div className="dt-input-row">
            <input
              id="exec-filepath-input"
              type="text"
              className="dt-input"
              data-testid="exec-filepath-input"
              placeholder="C:\backups\dump.sql"
              value={filePath}
              disabled={isRunning || sourceMode !== 'file'}
              onChange={(e) => {
                setSourceMode('file');
                setFilePath(e.target.value);
                if (e.target.value) setSqlContent('');
              }}
            />
            <button
              type="button"
              className="dt-btn"
              onClick={() => void handleBrowseFile()}
              disabled={isRunning}
              data-testid="exec-browse-btn"
            >
              <FolderOpen size={14} /> Browse
            </button>
          </div>
        </div>

        <div className="dt-field">
          <label htmlFor="exec-sql-content-input">Paste SQL Script</label>
          <textarea
            id="exec-sql-content-input"
            className="dt-textarea"
            data-testid="exec-sql-content-input"
            placeholder="Paste SQL batch statements here..."
            value={sqlContent}
            disabled={isRunning}
            onChange={(e) => {
              setSourceMode('paste');
              setSqlContent(e.target.value);
              if (e.target.value) setFilePath('');
            }}
          />
        </div>
      </div>

      {/* Step 2: Target & Options */}
      <div className="dt-step-panel dt-form-grid" data-active={step === 1}>
        <div className="dt-review-card">
          <div className="dt-review-row">
            <span className="dt-review-label">Target Database</span>
            <strong>{database || 'Active Connection'}</strong>
          </div>
          {environment && (
            <div className="dt-review-row">
              <span className="dt-review-label">Environment</span>
              <strong>{environment}</strong>
            </div>
          )}
        </div>

        <label className="dt-checkbox-row">
          <input
            type="checkbox"
            data-testid="exec-use-tx-checkbox"
            checked={useTransaction}
            disabled={isRunning}
            onChange={(e) => setUseTransaction(e.target.checked)}
          />
          Wrap batch in transaction (BEGIN / COMMIT / ROLLBACK)
        </label>
        <div className="dt-hint">
          Note: DDL statements (CREATE, ALTER, DROP) may cause implicit commits in MySQL/MariaDB regardless of transaction wrapping.
        </div>

        <label className="dt-checkbox-row">
          <input
            type="checkbox"
            data-testid="exec-continue-error-checkbox"
            checked={continueOnError}
            disabled={isRunning}
            onChange={(e) => setContinueOnError(e.target.checked)}
          />
          Continue on error (unchecked = Stop on First Error)
        </label>
      </div>

      {/* Step 3: Review */}
      <div className="dt-step-panel dt-form-grid" data-active={step === 2}>
        <div className="dt-review-card">
          <div className="dt-review-row">
            <span className="dt-review-label">Source</span>
            <strong>
              {effectiveSourceMode === 'file' ? filePath.trim() || 'Open File Dialog' : 'Pasted SQL Script'}
            </strong>
          </div>
          <div className="dt-review-row">
            <span className="dt-review-label">Target Database</span>
            <strong>{database || 'Active Connection'}</strong>
          </div>
          <div className="dt-review-row">
            <span className="dt-review-label">Error Policy</span>
            <strong>{continueOnError ? 'Continue on Error' : 'Stop on First Error'}</strong>
          </div>
          <div className="dt-review-row">
            <span className="dt-review-label">Transaction</span>
            <strong>{useTransaction ? 'Enabled' : 'Disabled'}</strong>
          </div>
        </div>

        {effectiveSourceMode === 'paste' && boundedPreview && (
          <pre
            style={{
              margin: 0,
              padding: 10,
              background: '#1a1a1a',
              borderRadius: 6,
              fontSize: 13,
              maxHeight: 150,
              overflow: 'auto',
            }}
          >
            {boundedPreview}
          </pre>
        )}

        {isProd && (
          <label className="dt-checkbox-row" style={{ color: '#f59e0b' }}>
            <input
              type="checkbox"
              checked={prodConfirmed}
              onChange={(e) => setProdConfirmed(e.target.checked)}
              data-testid="exec-prod-confirm-checkbox"
            />
            I confirm executing this script against the PRODUCTION target ({database || 'active connection'}).
          </label>
        )}

        {!sessionId && (
          <div className="dt-result-banner error">Select an active connection session first.</div>
        )}
      </div>

      {/* Step 4: Progress & Result */}
      <div className="dt-step-panel dt-form-grid" data-active={step === 3}>
        {isRunning && (
          <div className="dt-review-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span>{progressMessage || 'Executing SQL script...'}</span>
              <strong data-testid="exec-progress-percent">{progressPercent}%</strong>
            </div>
            <div style={{ width: '100%', height: 8, background: 'rgba(255,255,255,0.12)', borderRadius: 4, overflow: 'hidden', margin: '8px 0' }}>
              <div style={{ width: `${progressPercent}%`, height: '100%', background: 'var(--fluent-accent-primary, #0078d4)', transition: 'width 0.15s ease' }} />
            </div>
            {controlMessage && <div className="dt-hint">{controlMessage}</div>}
            <div>
              <button
                type="button"
                className="dt-btn"
                onClick={() => void handleCancelJob()}
                data-testid="exec-cancel-job-btn"
              >
                <Square size={14} /> Stop Execution
              </button>
            </div>
          </div>
        )}

        {result && (
          <div
            className={`dt-result-banner ${result.success ? 'success' : 'error'}`}
            data-testid="exec-result-banner"
          >
            <div>
              {result.success
                ? `Executed ${result.succeededStatements}/${result.executedStatements} statement(s) successfully (${result.elapsedMs} ms)`
                : `Completed with errors: ${result.succeededStatements}/${result.executedStatements} succeeded, ${result.failedStatements} failed — ${result.error || result.errors[0]?.error || ''}`}
            </div>
            {result.errors && result.errors.length > 0 && (
              <ul style={{ margin: '8px 0 0 18px', padding: 0, fontSize: 13 }}>
                {result.errors.slice(0, 10).map((errItem, idx) => (
                  <li key={idx}>
                    Statement #{errItem.statementIndex + 1}: {errItem.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </DialogShell>
  );
};
