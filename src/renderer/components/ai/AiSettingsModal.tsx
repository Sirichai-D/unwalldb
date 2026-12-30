import React, { useEffect, useRef, useState } from 'react';
import { DialogShell } from '../common/DialogShell';
import {
  AI_TIMEOUT_MIN_SEC,
  AI_TIMEOUT_MAX_SEC,
  type AiConfigSnapshot,
  type AiProviderKind,
  type AiProviderSummary,
  type AiSaveResult,
  type AiSchemaPolicy,
  type AiSettings,
  type AiThinking,
} from '../../../shared/types/ai';
import './ai-settings.css';

const KIND_LABEL: Record<AiProviderKind, string> = { local: 'Local', internal: 'Internal', external: 'External' };

/** The timeout and policy, before they are saved */
interface Draft {
  /** Text, so it can be typed freely */
  timeout: string;
  schemaPolicy: AiSchemaPolicy;
}

interface ProviderForm {
  id?: string;
  name: string;
  kind: AiProviderKind;
  chatUrl: string;
  apiKey: string;
  clearKey: boolean;
  hasKey: boolean;
  thinking: AiThinking;
  /** The built-in row keeps its name and kind */
  builtin: boolean;
}

interface Status {
  ok: boolean;
  text: string;
}

/** A provider's model list in the table, fetched when its picker is first clicked */
interface RowModels {
  loading: boolean;
  models?: string[];
  error?: string;
}

const draftOf = (s: AiSettings): Draft => ({
  timeout: String(s.timeoutSec),
  schemaPolicy: s.schemaPolicy,
});

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const AiSettingsModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [config, setConfig] = useState<AiConfigSnapshot | null>(null);
  const [loadFailure, setLoadFailure] = useState('');
  // Unsaved settings, apart from `config` so that saving a provider does not wipe them
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [settingsStatus, setSettingsStatus] = useState<Status | null>(null);
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<Status | null>(null);
  const [form, setForm] = useState<ProviderForm | null>(null);
  const [formError, setFormError] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  // Check Connection in the provider form, before it is saved
  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<Status | null>(null);
  const checkSeq = useRef(0);
  // A reply is dropped when its number is no longer the latest
  const testSeq = useRef(0);
  const [rowModels, setRowModels] = useState<Record<string, RowModels>>({});
  const rowSeq = useRef<Record<string, number>>({});
  const rowPickers = useRef<Record<string, HTMLSelectElement | null>>({});
  const openPicker = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    window.unwalldbApi.ai.getConfig().then(
      (loaded) => {
        if (!alive) return;
        setConfig(loaded);
        setDraft(draftOf(loaded.settings));
      },
      (err) => alive && setLoadFailure(messageOf(err))
    );
    return () => {
      alive = false;
    };
  }, []);

  // The provider and model in use; the top of the dialog is about them
  const inUse = config?.providers.find((p) => p.inUse);
  const external = inUse?.kind === 'external';

  // All table names never go outside: on load, and when the one in use changes or is edited
  useEffect(() => {
    if (external && draft?.schemaPolicy === 'all-names-local') {
      setDraft({ ...draft, schemaPolicy: 'selected-only' });
    }
  }, [external, draft]);

  // Keeps focus in the dialog when the focused control is about to be disabled or removed, or Esc stops reaching it
  const holdFocus = () => rootRef.current?.focus();

  const clearTest = () => {
    testSeq.current++;
    setTesting(false);
    setTestStatus(null);
  };

  const editDraft = (patch: Partial<Draft>) => {
    setDraft((d) => d && { ...d, ...patch });
    setSettingsStatus(null);
  };

  const clearRowModels = (providerId: string) => {
    rowSeq.current[providerId] = (rowSeq.current[providerId] ?? 0) + 1;
    setRowModels(({ [providerId]: _dropped, ...rest }) => rest);
  };

  const loadRowModels = async (providerId: string) => {
    const seq = (rowSeq.current[providerId] = (rowSeq.current[providerId] ?? 0) + 1);
    setRowModels((all) => ({ ...all, [providerId]: { loading: true } }));
    let next: RowModels;
    try {
      const res = await window.unwalldbApi.ai.fetchModels(providerId);
      next = !res.ok
        ? { loading: false, error: res.error || 'Could not fetch models' }
        : res.models.length === 0
          ? { loading: false, error: 'No models returned' }
          : { loading: false, models: res.models };
    } catch (err) {
      next = { loading: false, error: messageOf(err) };
    }
    if (seq !== rowSeq.current[providerId]) return;
    if (next.models) openPicker.current = providerId;
    setRowModels((all) => ({ ...all, [providerId]: next }));
  };

  // Opens the list that has just loaded, as the click that asked for it meant to
  useEffect(() => {
    const id = openPicker.current;
    const picker = id ? rowPickers.current[id] : null;
    if (!picker) return;
    openPicker.current = null;
    picker.focus();
    try {
      picker.showPicker();
    } catch {
      // no longer a user gesture: it stays focused, one more click opens it
    }
  }, [rowModels]);

  const timeoutSec = Number(draft?.timeout);
  const timeoutValid =
    Number.isInteger(timeoutSec) && timeoutSec >= AI_TIMEOUT_MIN_SEC && timeoutSec <= AI_TIMEOUT_MAX_SEC;
  const readOnly = Boolean(config?.loadError);

  /** Runs a save and shows its outcome in the status next to Save */
  const runSave = async (save: () => Promise<AiSaveResult>, done: (saved: AiConfigSnapshot) => string) => {
    holdFocus();
    setBusy(true);
    setSettingsStatus(null);
    try {
      const res = await save();
      if (res.ok) {
        setConfig(res.config);
        setSettingsStatus({ ok: true, text: done(res.config) });
      } else {
        setSettingsStatus({ ok: false, text: res.error });
      }
    } catch (err) {
      setSettingsStatus({ ok: false, text: messageOf(err) });
    }
    setBusy(false);
  };

  /** A model picked in the table is remembered for that provider; Active puts it in use */
  const pickRowModel = (p: AiProviderSummary, model: string) =>
    runSave(
      () => window.unwalldbApi.ai.setProviderModel({ providerId: p.id, model }),
      () => `${p.name}: ${model} saved. Click Active to use it`
    );

  const testConnection = async () => {
    if (!inUse || !config) return;
    holdFocus();
    const seq = ++testSeq.current;
    setTesting(true);
    setTestStatus(null);
    let status: Status;
    try {
      const res = await window.unwalldbApi.ai.testConnection({
        providerId: inUse.id,
        model: config.settings.model,
        timeoutSec,
      });
      status = res.ok
        ? { ok: true, text: `Connected (${res.seconds.toFixed(1)}s)` }
        : { ok: false, text: res.reason || 'Connection failed' };
    } catch {
      // Not the raw message: it may carry the URL
      status = { ok: false, text: 'Connection failed' };
    }
    if (seq !== testSeq.current) return;
    setTesting(false);
    setTestStatus(status);
  };

  const saveSettings = () => {
    if (!draft) return;
    return runSave(
      () => window.unwalldbApi.ai.saveSettings({ timeoutSec, schemaPolicy: draft.schemaPolicy }),
      (saved) => {
        setDraft(draftOf(saved.settings));
        return 'Settings saved';
      }
    );
  };

  const activate = (p: AiProviderSummary, model: string) => {
    if (!config) return;
    clearTest();
    return runSave(
      () => window.unwalldbApi.ai.setActive({ providerId: p.id, model }),
      (saved) => {
        // An unsaved timeout stays; the policy only when it had to change
        if (saved.settings.schemaPolicy !== config.settings.schemaPolicy) {
          setDraft((d) => d && { ...d, schemaPolicy: saved.settings.schemaPolicy });
        }
        return `In use: ${p.name} · ${saved.settings.model}`;
      }
    );
  };

  const clearCheck = () => {
    checkSeq.current++;
    setChecking(false);
    setCheckStatus(null);
  };

  // What the form sends: a key only when one is typed, or clearKey
  const formInput = (f: ProviderForm) => ({
    ...(f.id ? { id: f.id } : {}),
    name: f.name.trim(),
    kind: f.kind,
    chatUrl: f.chatUrl.trim(),
    thinking: f.thinking,
    ...(f.clearKey ? { clearKey: true } : f.apiKey ? { apiKey: f.apiKey } : {}),
  });

  const checkProvider = async () => {
    if (!form) return;
    holdFocus();
    const seq = ++checkSeq.current;
    setChecking(true);
    setCheckStatus(null);
    let status: Status;
    try {
      const res = await window.unwalldbApi.ai.checkProvider(formInput(form));
      status = res.ok
        ? { ok: true, text: `Connected: ${res.models.length} model${res.models.length === 1 ? '' : 's'} found` }
        : { ok: false, text: res.error || 'Connection failed' };
    } catch {
      status = { ok: false, text: 'Connection failed' };
    }
    if (seq !== checkSeq.current) return;
    setChecking(false);
    setCheckStatus(status);
  };

  // A change to what is checked makes the last result stale
  const editForm = (patch: Partial<ProviderForm>) => {
    setForm((f) => f && { ...f, ...patch });
    if ('kind' in patch || 'chatUrl' in patch || 'apiKey' in patch || 'clearKey' in patch) clearCheck();
  };

  const openForm = (p?: AiProviderSummary) => {
    clearCheck();
    setConfirmId(null);
    setFormError('');
    setForm({
      id: p?.id,
      name: p?.name ?? '',
      kind: p?.kind ?? 'local',
      chatUrl: p?.chatUrl ?? '',
      apiKey: '',
      clearKey: false,
      hasKey: p?.hasKey ?? false,
      thinking: p?.thinking ?? 'default',
      builtin: Boolean(p?.builtin),
    });
  };

  const closeForm = () => {
    holdFocus();
    clearCheck();
    setForm(null);
  };

  const closeConfirm = () => {
    holdFocus();
    setConfirmId(null);
  };

  const saveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    holdFocus();
    setBusy(true);
    setFormError('');
    try {
      const res = await window.unwalldbApi.ai.saveProvider(formInput(form));
      if (res.ok) {
        setConfig(res.config);
        // Its URL or key may have changed, so what was fetched and tested no longer holds
        if (form.id) clearRowModels(form.id);
        if (form.id && form.id === inUse?.id) clearTest();
        closeForm();
      } else {
        setFormError(res.error);
      }
    } catch (err) {
      setFormError(messageOf(err));
    }
    setBusy(false);
  };

  const deleteProvider = async (id: string) => {
    closeConfirm();
    setBusy(true);
    setDeleteError('');
    try {
      const res = await window.unwalldbApi.ai.deleteProvider(id);
      if (res.ok) {
        setConfig(res.config);
        clearRowModels(id);
        if (form?.id === id) setForm(null);
      } else {
        setDeleteError(res.error);
      }
    } catch (err) {
      setDeleteError(messageOf(err));
    }
    setBusy(false);
  };

  const loadError = loadFailure || config?.loadError;

  return (
    <DialogShell
      isOpen
      title="AI Settings"
      titleId="ai-settings-title"
      size="lg"
      allowBackdropClose={false}
      isBusy={busy}
      onRequestClose={(reason) => {
        if (reason === 'escape' && confirmId) closeConfirm();
        else if (reason === 'escape' && form) closeForm();
        else onClose();
      }}
      footer={
        <button type="button" className="dialog-btn-secondary" data-testid="ai-close-btn" disabled={busy} onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="ai-settings" ref={rootRef} tabIndex={-1}>
        {loadError && (
          <div className="ai-banner ai-banner-error" role="alert" data-testid="ai-load-error">
            {loadError}
          </div>
        )}
        {!config && !loadFailure && <p className="ai-hint">Loading…</p>}

        {config && draft && (
          <>
            <section>
              <h3>Active AI Configuration</h3>
              <p className="ai-hint" data-testid="ai-active-summary">
                {inUse
                  ? `In use: ${inUse.name} · ${config.settings.model}`
                  : 'No provider in use. Pick a model in AI Providers below, then click Active.'}
              </p>
              <div className="dialog-grid-2col">
                <label className="ai-field">
                  <span>Timeout (seconds)</span>
                  <input
                    type="number"
                    min={AI_TIMEOUT_MIN_SEC}
                    max={AI_TIMEOUT_MAX_SEC}
                    data-testid="ai-timeout-input"
                    value={draft.timeout}
                    onChange={(e) => {
                      editDraft({ timeout: e.target.value });
                      clearTest();
                    }}
                  />
                  {!timeoutValid && (
                    <span className="ai-error" data-testid="ai-timeout-error">
                      Enter a whole number, {AI_TIMEOUT_MIN_SEC}–{AI_TIMEOUT_MAX_SEC}
                    </span>
                  )}
                </label>

                <label className="ai-field">
                  <span>Schema Sharing Policy</span>
                  <select
                    data-testid="ai-policy-select"
                    value={draft.schemaPolicy}
                    onChange={(e) => editDraft({ schemaPolicy: e.target.value as AiSchemaPolicy })}
                  >
                    <option value="sql-only">SQL Only (No Schema)</option>
                    <option value="selected-only">Selected Tables Only</option>
                    <option value="referenced-and-selected">Referenced + Selected Tables</option>
                    <option value="all-names-local" disabled={external}>
                      All Table Names (Local / Internal only)
                    </option>
                  </select>
                  {external && draft.schemaPolicy === 'referenced-and-selected' && (
                    <span className="ai-hint" data-testid="ai-referenced-note">
                      Tables referenced in your SQL are also sent to this external provider.
                    </span>
                  )}
                </label>
              </div>

              {external && (
                <div className="ai-banner ai-banner-warning" data-testid="ai-external-warning">
                  Warning: External provider — SQL queries and selected schema metadata will be sent outside your
                  network. Row data and credentials are never sent.
                </div>
              )}

              <div className="ai-actions">
                <button
                  type="button"
                  className="dialog-btn-secondary"
                  data-testid="ai-test-btn"
                  disabled={!inUse || !timeoutValid || testing}
                  title={inUse ? undefined : 'No provider in use'}
                  onClick={testConnection}
                >
                  Test Connection
                </button>
                <span
                  className={testStatus ? (testStatus.ok ? 'ai-ok' : 'ai-error') : 'ai-hint'}
                  role="status"
                  data-testid="ai-test-result"
                >
                  {testing ? 'Testing…' : testStatus?.text}
                </span>
                <span className="ai-spacer" />
                {settingsStatus && (
                  <span
                    className={settingsStatus.ok ? 'ai-ok' : 'ai-error'}
                    role="status"
                    data-testid="ai-settings-status"
                  >
                    {settingsStatus.text}
                  </span>
                )}
                <button
                  type="button"
                  className="dialog-btn-primary"
                  data-testid="ai-save-settings-btn"
                  disabled={!timeoutValid || readOnly || busy}
                  onClick={saveSettings}
                >
                  Save Settings
                </button>
              </div>
            </section>

            <section>
              <h3>AI Providers</h3>
              <table className="ai-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Kind</th>
                    <th>Endpoint URL</th>
                    <th>Model</th>
                    <th>API Key</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {config.providers.map((p) => {
                    const shown = p.model ?? '';
                    const row = rowModels[p.id];
                    const live = p.inUse && shown === config.settings.model;
                    return (
                    <tr key={p.id} data-testid={`ai-provider-row-${p.id}`}>
                      <td>{p.name}</td>
                      <td>{KIND_LABEL[p.kind]}</td>
                      <td className="ai-url">{p.chatUrl}</td>
                      <td className="ai-row-model">
                        {row?.models ? (
                          <select
                            data-testid={`ai-row-model-${p.id}`}
                            aria-label={`Model for ${p.name}`}
                            ref={(el) => {
                              rowPickers.current[p.id] = el;
                            }}
                            value={shown}
                            disabled={readOnly || busy}
                            onChange={(e) => pickRowModel(p, e.target.value)}
                          >
                            <option value="" disabled>
                              Choose a model ({row.models.length})…
                            </option>
                            {[...new Set([...(shown ? [shown] : []), ...row.models])].map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <button
                            type="button"
                            className="ai-row-model-btn"
                            data-testid={`ai-row-model-btn-${p.id}`}
                            aria-label={`Choose a model for ${p.name}`}
                            disabled={row?.loading}
                            onClick={() => loadRowModels(p.id)}
                          >
                            <span>{row?.loading ? 'Loading…' : shown || 'Choose…'}</span>
                            <span aria-hidden="true">▾</span>
                          </button>
                        )}
                        {row?.error && (
                          <span className="ai-error" data-testid={`ai-row-model-error-${p.id}`}>
                            {row.error}
                          </span>
                        )}
                      </td>
                      <td>{!p.hasKey ? 'None' : p.keyLast4 ? `Set (••••${p.keyLast4})` : 'Set'}</td>
                      <td>
                        {p.inUse ? (
                          <span className="ai-ok ai-in-use" title={`In use with ${config.settings.model}`}>
                            ● In use
                          </span>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td>
                        {confirmId === p.id ? (
                          <div className="ai-inline">
                            <span>Delete?</span>
                            <button
                              type="button"
                              className="dialog-btn-danger btn-xs"
                              data-testid="ai-delete-confirm-btn"
                              disabled={busy}
                              onClick={() => deleteProvider(p.id)}
                            >
                              Delete
                            </button>
                            <button type="button" className="dialog-btn-secondary btn-xs" autoFocus onClick={closeConfirm}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="ai-inline">
                            <button
                              type="button"
                              className="dialog-btn-primary btn-xs"
                              data-testid={`ai-activate-btn-${p.id}`}
                              disabled={!shown || live || readOnly || busy}
                              title={!shown ? 'Choose a model first' : live ? 'Already in use' : `Use ${shown}`}
                              onClick={() => activate(p, shown)}
                            >
                              Active
                            </button>
                            <button
                              type="button"
                              className="dialog-btn-secondary btn-xs"
                              data-testid={`ai-edit-btn-${p.id}`}
                              disabled={busy}
                              onClick={() => openForm(p)}
                            >
                              Edit
                            </button>
                            {!p.builtin && (
                              <button
                                type="button"
                                className="dialog-btn-danger btn-xs"
                                data-testid={`ai-delete-btn-${p.id}`}
                                disabled={p.inUse || readOnly || busy}
                                title={p.inUse ? 'The active provider cannot be deleted' : undefined}
                                onClick={() => {
                                  setDeleteError('');
                                  setConfirmId(p.id);
                                }}
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              {deleteError && (
                <div className="ai-error" role="alert" data-testid="ai-delete-error">
                  {deleteError}
                </div>
              )}

              <div className="ai-actions">
                <button
                  type="button"
                  className="dialog-btn-secondary btn-xs"
                  data-testid="ai-add-provider-btn"
                  disabled={busy}
                  onClick={() => openForm()}
                >
                  + Add Provider
                </button>
              </div>

              {form && (
                // Keyed, so that switching to another provider focuses the name again
                <form key={form.id ?? 'new'} className="ai-form" data-testid="ai-provider-form" onSubmit={saveProvider}>
                  <h4>{form.id ? 'Edit Provider' : 'Add Provider'}</h4>
                  <div className="dialog-grid-2col">
                    <label className="ai-field">
                      <span>Name</span>
                      <input
                        autoFocus
                        data-testid="ai-form-name"
                        disabled={form.builtin}
                        value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                      />
                    </label>
                    <label className="ai-field">
                      <span>Kind</span>
                      <select
                        data-testid="ai-form-kind"
                        disabled={form.builtin}
                        value={form.kind}
                        onChange={(e) => editForm({ kind: e.target.value as AiProviderKind })}
                      >
                        {Object.entries(KIND_LABEL).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <span className="ai-hint">Local = this computer only; a server on your network is Internal</span>
                    </label>
                    <label className="ai-field">
                      <span>Chat Completions URL</span>
                      <input
                        data-testid="ai-form-url"
                        value={form.chatUrl}
                        onChange={(e) => editForm({ chatUrl: e.target.value })}
                      />
                      <span className="ai-hint">Must end with /chat/completions</span>
                    </label>
                    <label className="ai-field">
                      <span>Thinking</span>
                      <select
                        data-testid="ai-form-thinking"
                        value={form.thinking}
                        onChange={(e) => setForm({ ...form, thinking: e.target.value as AiThinking })}
                      >
                        <option value="default">Model default</option>
                        <option value="off">Off (faster answers)</option>
                      </select>
                      <span className="ai-hint">Off sends reasoning_effort "none"; also the Think switch in the AI panel</span>
                    </label>
                    <div className="ai-field">
                      <label htmlFor="ai-key">API Key</label>
                      <input
                        id="ai-key"
                        type="password"
                        autoComplete="new-password"
                        data-testid="ai-form-key"
                        placeholder={form.hasKey ? 'Leave blank to keep the saved key' : ''}
                        disabled={form.clearKey}
                        value={form.apiKey}
                        onChange={(e) => editForm({ apiKey: e.target.value })}
                      />
                      {form.hasKey && (
                        <label className="ai-inline">
                          <input
                            type="checkbox"
                            data-testid="ai-form-clear-key"
                            checked={form.clearKey}
                            onChange={(e) => editForm({ clearKey: e.target.checked, apiKey: '' })}
                          />
                          Clear saved key
                        </label>
                      )}
                    </div>
                  </div>
                  {formError && (
                    <div className="ai-error" role="alert" data-testid="ai-form-error">
                      {formError}
                    </div>
                  )}
                  <div className="ai-actions">
                    <button
                      type="button"
                      className="dialog-btn-secondary btn-xs"
                      data-testid="ai-form-check-btn"
                      disabled={!form.chatUrl.trim() || checking}
                      onClick={checkProvider}
                    >
                      {checking ? 'Checking…' : 'Check Connection'}
                    </button>
                    {checkStatus && (
                      <span
                        className={checkStatus.ok ? 'ai-ok' : 'ai-error'}
                        role="status"
                        data-testid="ai-form-check-result"
                      >
                        {checkStatus.text}
                      </span>
                    )}
                    <span className="ai-spacer" />
                    <button type="button" className="dialog-btn-secondary btn-xs" disabled={busy} onClick={closeForm}>
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="dialog-btn-primary btn-xs"
                      data-testid="ai-form-save-btn"
                      disabled={readOnly || busy}
                    >
                      {form.id ? 'Save Provider' : 'Add Provider'}
                    </button>
                  </div>
                </form>
              )}
            </section>
          </>
        )}
      </div>
    </DialogShell>
  );
};
