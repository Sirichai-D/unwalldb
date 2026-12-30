import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ClipboardCheck, ClipboardCopy, Copy, Plus, SendHorizontal, Settings, Square, X } from 'lucide-react';
import { AiExternalAckModal } from './AiExternalAckModal';
import { AiPayloadPreviewDialog } from './AiPayloadPreviewDialog';
import { historyOf, isEmpty, newConversation, summarize, targetOf, turnsToFold, type Conversation } from './ai-conversation';
import { activeProvider, messageOf, runAiRequest } from './ai-request';
import type {
  AiConfigSnapshot,
  AiExplainNode,
  AiPayloadPreview,
  AiQueryMode,
  AiQueryRequest,
  AiQueryResponse,
  AiTurn,
} from '../../../shared/types/ai';
import type { DatabaseDialect } from '../../../shared/types/connection';
import './ai-assistant.css';

export interface AiAssistantPanelProps {
  /** '' = no connection */
  sessionId: string;
  database?: string;
  dialect: DatabaseDialect;
  environment: 'dev' | 'staging' | 'prod';
  /** Names that can be attached */
  tables: string[];
  /** The whole editor text */
  getEditorSql(): string;
  /** The selection, else the statement at the cursor */
  getTargetSql(): string;
  /** undefined unless the last EXPLAIN matches */
  getExplainNodes(sql: string): AiExplainNode[] | undefined;
  onApply(kind: 'insert-at-cursor' | 'replace-all' | 'replace-target' | 'insert-below', sql: string, source?: string): void;
  onOpenSettings(): void;
  onClose(): void;
  /** Set by "Fix with AI"; a new id starts a fix-error request */
  fixRequest: { id: number; sql: string; errorMessage: string; sessionId: string; database?: string } | null;
  /** Kept mounted, so the feed survives */
  hidden: boolean;
}

const MAX_TABLES = 10;
const CONFIG_EVENT = 'unwalldb:ai-config-changed';
const WIDTH_KEY = 'unwalldb:ai-panel-width';
const WIDTH_DEFAULT = 360;
const WIDTH_MIN = 280;
const WIDTH_MAX = 900;

/** Kept within the limits, and never more than 70% of the window */
const clampWidth = (w: number) =>
  Math.round(Math.min(Math.max(w, WIDTH_MIN), Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, window.innerWidth * 0.7))));

function savedWidth(): number {
  const n = Number(window.localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(n) && n > 0 ? clampWidth(n) : WIDTH_DEFAULT;
}

/** The models of the provider in use, fetched when the model badge is first clicked */
interface HeaderModels {
  providerId: string;
  loading: boolean;
  models?: string[];
  error?: string;
}
const MODE_LABEL: Record<AiQueryMode, string> = {
  'text-to-sql': 'Text to SQL',
  'fix-error': 'Fix error',
  'explain-optimize': 'Explain',
  'preflight-review': 'Pre-flight review',
  compact: 'Summary',
};

interface Card {
  id: string;
  mode: AiQueryMode;
  userText: string;
  /** The SQL an answer would replace */
  source?: string;
  status: 'waiting' | 'done' | 'error' | 'stopped';
  error?: string;
  response?: AiQueryResponse;
  summarizing?: boolean;
  /** Not a request: the line that marks where a new conversation begins */
  marker?: boolean;
}

interface Job {
  requestId: string;
  /** Answers the external-provider question while it is open */
  answerAck?: (accepted: boolean) => void;
}

type RequestBody =
  | { mode: 'text-to-sql'; prompt: string }
  | { mode: 'fix-error'; sql: string; errorMessage: string }
  | { mode: 'explain-optimize'; sql: string; explainNodes?: AiExplainNode[] };

type Target = Pick<AiQueryRequest, 'sessionId' | 'database' | 'selectedTables' | 'currentSql'>;

/** **bold** as bold; the rest as plain text (line breaks kept by the CSS) */
function richText(text: string): React.ReactNode {
  return text.split(/\*\*([^*\n][^*]*?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}

/** An answer as plain text, for the clipboard */
function answerText(response: AiQueryResponse): string {
  return [
    response.explanation?.replace(/\*\*/g, ''),
    ...(response.suggestions ?? []).map((s) => `- ${s.replace(/\*\*/g, '')}`),
    response.sql,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function turnOf(body: RequestBody, { sql, explanation, suggestions }: AiQueryResponse): AiTurn {
  const reply = { sql, explanation, suggestions };
  // field by field: the plan must not go back with the history
  if (body.mode === 'text-to-sql') return { mode: body.mode, prompt: body.prompt, reply };
  if (body.mode === 'fix-error') return { mode: body.mode, sql: body.sql, errorMessage: body.errorMessage, reply };
  return { mode: body.mode, sql: body.sql, reply };
}

export const AiAssistantPanel: React.FC<AiAssistantPanelProps> = (props) => {
  const { sessionId, database, dialect, tables, fixRequest, hidden } = props;
  const [config, setConfig] = useState<AiConfigSnapshot | null>(null);
  const [configError, setConfigError] = useState('');
  const [attached, setAttached] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [cards, setCards] = useState<Card[]>([]);
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState<AiPayloadPreview | null>(null);
  const [preview, setPreview] = useState<AiPayloadPreview | null>(null);
  const [previewNote, setPreviewNote] = useState('');
  const [previewError, setPreviewError] = useState('');
  const jobRef = useRef<Job | null>(null);
  const configCall = useRef(0);
  const previewCall = useRef(0);
  const feedRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const here = targetOf(sessionId, database);
  const convRef = useRef<Conversation>(newConversation(here));
  // during render, not in an effect: a deferred "Fix with AI" must already see the new one
  if (convRef.current.target !== here) convRef.current = newConversation(here);

  const refreshConfig = useCallback(async () => {
    const call = ++configCall.current;
    try {
      const next = await window.unwalldbApi.ai.getConfig();
      if (call !== configCall.current) return;
      setConfig(next);
      setConfigError('');
    } catch (err) {
      if (call === configCall.current) setConfigError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    if (!hidden) void refreshConfig();
  }, [hidden, refreshConfig]);

  useEffect(() => {
    const onChanged = () => void refreshConfig();
    window.addEventListener(CONFIG_EVENT, onChanged);
    return () => window.removeEventListener(CONFIG_EVENT, onChanged);
  }, [refreshConfig]);

  // What was copied last, by card ('<id>' for the answer, '<id>:sql' for the SQL), for a short tick
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyText = (key: string, text: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(key);
      setTimeout(() => setCopiedId((id) => (id === key ? null : id)), 1500);
    });
  // The highlighted table in the Add table list, for the arrow keys and Enter
  const [activeOption, setActiveOption] = useState(-1);

  // Thinking belongs to the provider, so every panel that uses it follows
  const [thinkError, setThinkError] = useState('');
  const toggleThink = async (providerId: string, off: boolean) => {
    setThinkError('');
    try {
      const res = await window.unwalldbApi.ai.setProviderThinking({ providerId, thinking: off ? 'default' : 'off' });
      if (!res.ok) return setThinkError(res.error);
      setConfig(res.config);
      window.dispatchEvent(new Event(CONFIG_EVENT));
    } catch (err) {
      setThinkError(messageOf(err));
    }
  };

  // Width: drag the left edge, arrow keys on it, double-click for the default
  const [width, setWidth] = useState(savedWidth);
  const keepWidth = (w: number) => {
    const next = clampWidth(w);
    setWidth(next);
    window.localStorage.setItem(WIDTH_KEY, String(next));
  };
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    const handle = e.currentTarget;
    handle.setPointerCapture?.(e.pointerId);
    // The panel is on the right: dragging left makes it wider
    const move = (ev: PointerEvent) => setWidth(clampWidth(startWidth + startX - ev.clientX));
    const up = (ev: PointerEvent) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      keepWidth(startWidth + startX - ev.clientX);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  // Changing the model from the header puts it in use, as Active in AI Settings does
  const [headerModels, setHeaderModels] = useState<HeaderModels | null>(null);
  const [modelError, setModelError] = useState('');
  const modelSeq = useRef(0);
  const modelPicker = useRef<HTMLSelectElement>(null);
  const openModelPicker = useRef(false);

  const loadModels = async (providerId: string) => {
    const seq = ++modelSeq.current;
    setModelError('');
    setHeaderModels({ providerId, loading: true });
    let next: HeaderModels;
    try {
      const res = await window.unwalldbApi.ai.fetchModels(providerId);
      next = !res.ok
        ? { providerId, loading: false, error: res.error || 'Could not fetch models' }
        : res.models.length === 0
          ? { providerId, loading: false, error: 'No models returned' }
          : { providerId, loading: false, models: res.models };
    } catch (err) {
      next = { providerId, loading: false, error: messageOf(err) };
    }
    if (seq !== modelSeq.current) return;
    if (next.models) openModelPicker.current = true;
    if (next.error) setModelError(next.error);
    setHeaderModels(next);
  };

  // Opens the list that has just loaded, as the click that asked for it meant to
  useEffect(() => {
    if (!openModelPicker.current || !modelPicker.current) return;
    openModelPicker.current = false;
    modelPicker.current.focus();
    try {
      modelPicker.current.showPicker();
    } catch {
      // no longer a user gesture: it stays focused, one more click opens it
    }
  }, [headerModels]);

  const switchModel = async (providerId: string, model: string) => {
    setModelError('');
    try {
      const res = await window.unwalldbApi.ai.setActive({ providerId, model });
      if (!res.ok) return setModelError(res.error);
      setConfig(res.config);
      window.dispatchEvent(new Event(CONFIG_EVENT));
    } catch (err) {
      setModelError(messageOf(err));
    }
  };

  const updateCard = (id: string, patch: Partial<Card>) =>
    setCards((all) => all.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  /** Ends the running request, whether or not it has been sent yet */
  const stop = useCallback(() => {
    const job = jobRef.current;
    if (!job) return;
    jobRef.current = null;
    job.answerAck?.(false);
    setAck(null);
    setBusy(false);
    updateCard(job.requestId, { status: 'stopped' });
    void window.unwalldbApi.ai.cancelRequest(job.requestId).catch(() => {});
  }, []);

  const dropPreview = useCallback(() => {
    previewCall.current++;
    setPreview(null);
    setPreviewError('');
  }, []);

  // A change of session, hiding and unmounting all end what is in progress
  useEffect(
    () => () => {
      stop();
      dropPreview();
    },
    [sessionId, stop, dropPreview],
  );
  useEffect(() => {
    if (!hidden) return;
    stop();
    dropPreview();
  }, [hidden, stop, dropPreview]);

  useEffect(() => setAttached([]), [sessionId, database]);

  const start = async (body: RequestBody, target: Target, userText: string, source?: string) => {
    if (jobRef.current) return;
    const job: Job = { requestId: crypto.randomUUID() };
    jobRef.current = job;
    const id = job.requestId;
    const finish = (patch: Partial<Card>) => {
      jobRef.current = null;
      setBusy(false);
      updateCard(id, patch);
    };
    setBusy(true);
    setCards((all) => [...all, { id, mode: body.mode, userText, source, status: 'waiting' }]);

    // A request for another connection or database (a fix from elsewhere) is outside the conversation.
    // Held here, so a late answer stays with the conversation it was asked in
    let conv: Conversation | undefined =
      targetOf(target.sessionId, target.database) === convRef.current.target ? convRef.current : undefined;

    /** Folds the older turns into the summary, by AI or else by a local line for each */
    const compact = async (request: AiQueryRequest): Promise<AiQueryRequest> => {
      const current = conv!;
      const folding = turnsToFold(current);
      if (folding.length === 0) return request;
      updateCard(id, { summarizing: true });
      let changed = false;
      const outcome = await runAiRequest(
        {
          mode: 'compact',
          sessionId: target.sessionId,
          database: target.database,
          selectedTables: [],
          previousSummary: current.summary || undefined,
          turns: folding,
        },
        {
          requestId: id,
          isStale: () => jobRef.current !== job || changed,
          onConfig: (fresh) => {
            // history must not follow new settings; main then refuses the request itself
            changed = fresh.settings.version !== current.version;
          },
          // the request it is for has been acknowledged under the same settings
          acknowledge: async () => false,
        },
      );
      updateCard(id, { summarizing: false });
      if (jobRef.current !== job || changed) return request;
      const written = outcome.kind === 'done' ? outcome.response.explanation?.trim() : '';
      current.summary = written || summarize(current.summary, folding);
      current.turns = current.turns.slice(folding.length);
      return { ...request, history: historyOf(current) } as AiQueryRequest;
    };

    const outcome = await runAiRequest({ ...target, ...body }, {
      requestId: id,
      isStale: () => jobRef.current !== job,
      onConfig: (fresh) => {
        setConfig(fresh);
        if (!conv) return;
        const { version } = fresh.settings;
        if (conv.version !== undefined && conv.version !== version && !isEmpty(conv)) {
          const next = newConversation(conv.target);
          if (convRef.current === conv) convRef.current = next;
          conv = next;
          setCards((all) => all.flatMap((c) => (c.id === id ? [{ ...c, id: `${id}-new`, marker: true }, c] : [c])));
        }
        conv.version = version;
        const history = historyOf(conv);
        return history && { ...target, ...body, history };
      },
      prepare: conv && compact,
      acknowledge: (payload) =>
        new Promise<boolean>((resolve) => {
          job.answerAck = (accepted) => {
            job.answerAck = undefined;
            setAck(null);
            resolve(accepted);
          };
          setAck(payload);
        }),
      onSent: () => {
        if (body.mode === 'text-to-sql') setPrompt((now) => (now.trim() === body.prompt ? '' : now));
      },
    });

    switch (outcome.kind) {
      case 'done':
        conv?.turns.push(turnOf(body, outcome.response));
        return finish({ status: 'done', response: outcome.response });
      case 'error':
        return finish({ status: 'error', error: outcome.error });
      case 'cancelled':
        return finish({ status: 'stopped' });
      case 'declined':
        jobRef.current = null;
        setBusy(false);
        setCards((all) => all.filter((c) => c.id !== id));
    }
  };

  const editorTarget = (): Target => ({
    sessionId,
    database,
    selectedTables: attached,
    currentSql: props.getEditorSql(),
  });

  const ready = sessionId !== '' && !busy;
  const canSend = ready && prompt.trim() !== '';

  const sendPrompt = () => {
    if (!canSend) return;
    const text = prompt.trim();
    void start({ mode: 'text-to-sql', prompt: text }, editorTarget(), text);
  };

  const explain = () => {
    const sql = props.getTargetSql();
    if (!sql.trim()) {
      setCards((all) => [
        ...all,
        { id: crypto.randomUUID(), mode: 'explain-optimize', userText: '', status: 'error', error: 'No SQL statement to explain.' },
      ]);
      return;
    }
    void start(
      { mode: 'explain-optimize', sql, explainNodes: props.getExplainNodes(sql) },
      editorTarget(),
      sql.trim(),
      sql,
    );
  };

  const previewPayload = async () => {
    if (!canSend) return;
    const call = ++previewCall.current;
    setPreviewError('');
    const text = prompt.trim();
    const target = editorTarget();
    try {
      const fresh = await window.unwalldbApi.ai.getConfig();
      if (call !== previewCall.current) return;
      setConfig(fresh);
      const conv = convRef.current;
      // turns written under other settings are not sent, so not previewed either
      const current = conv.version === fresh.settings.version;
      const history = current ? historyOf(conv) : undefined;
      const result = await window.unwalldbApi.ai.previewPayload({
        ...target,
        ...(history ? { history } : {}),
        mode: 'text-to-sql',
        prompt: text,
        requestId: crypto.randomUUID(),
        settingsVersion: fresh.settings.version,
      });
      if (call !== previewCall.current) return;
      if (result.ok) {
        setPreviewNote(current && turnsToFold(conv).length ? 'Older turns will be summarized when you send.' : '');
        setPreview(result.preview);
      }
      else setPreviewError(result.error);
    } catch (err) {
      if (call === previewCall.current) setPreviewError(messageOf(err));
    }
  };

  const fix = () => {
    if (!fixRequest || dialect === 'mongodb') return;
    stop();
    const elsewhere = fixRequest.sessionId !== sessionId || fixRequest.database !== database;
    void start(
      { mode: 'fix-error', sql: fixRequest.sql, errorMessage: fixRequest.errorMessage },
      {
        sessionId: fixRequest.sessionId,
        database: fixRequest.database,
        // the attached tables belong to the connection in the props
        selectedTables: elsewhere ? [] : attached,
        currentSql: props.getEditorSql(),
      },
      fixRequest.errorMessage,
      fixRequest.sql,
    );
  };
  const fixRef = useRef(fix);
  fixRef.current = fix;

  // Deferred, so StrictMode's mount-unmount-mount sends it once
  const fixId = fixRequest?.id;
  useEffect(() => {
    if (fixId === undefined) return;
    let live = true;
    queueMicrotask(() => {
      if (live) fixRef.current();
    });
    return () => {
      live = false;
    };
  }, [fixId]);

  useEffect(() => {
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [cards, hidden]);

  const provider = config ? activeProvider(config) : undefined;
  const earlier = historyOf(convRef.current)?.summary;
  const full = attached.length >= MAX_TABLES;
  const query = search.trim().toLowerCase();
  const options =
    !full && (searching || query)
      ? tables.filter((t) => !attached.includes(t) && t.toLowerCase().includes(query))
      : [];
  const highlighted = activeOption >= 0 && activeOption < options.length ? activeOption : -1;
  const attachTable = (table: string) => {
    setAttached((all) => [...all, table]);
    setSearch('');
    setActiveOption(-1);
    // This button goes away. At the limit the search is disabled, so the list just closes
    if (attached.length + 1 >= MAX_TABLES) setSearching(false);
    else searchRef.current?.focus();
  };

  const copyAnswerButton = (card: Card, response: AiQueryResponse) => (
    <button
      type="button"
      className="ai-icon-btn ai-copy-answer"
      data-testid="ai-copy-answer"
      aria-label="Copy answer"
      title={copiedId === card.id ? 'Copied' : 'Copy answer'}
      onClick={() => copyText(card.id, answerText(response))}
    >
      {copiedId === card.id ? <ClipboardCheck size={15} aria-hidden="true" /> : <ClipboardCopy size={15} aria-hidden="true" />}
    </button>
  );

  const applyButtons = (card: Card, sql: string, response: AiQueryResponse) => (
    <div className="ai-card-actions">
      {card.mode === 'text-to-sql' ? (
        <>
          <button type="button" className="ai-btn ai-btn-primary" data-testid="ai-apply-insert" onClick={() => props.onApply('insert-at-cursor', sql)}>
            Insert at Cursor
          </button>
          <button type="button" className="ai-btn" data-testid="ai-apply-replace-all" onClick={() => props.onApply('replace-all', sql)}>
            Replace All
          </button>
        </>
      ) : (
        <>
          <button type="button" className="ai-btn ai-btn-primary" data-testid="ai-apply-replace" onClick={() => props.onApply('replace-target', sql, card.source)}>
            Replace Statement
          </button>
          <button type="button" className="ai-btn" data-testid="ai-apply-below" onClick={() => props.onApply('insert-below', sql, card.source)}>
            Insert Below
          </button>
        </>
      )}
      {copyAnswerButton(card, response)}
    </div>
  );

  const renderBody = () => {
    if (dialect === 'mongodb') {
      return (
        <p className="ai-notice" data-testid="ai-mongo">
          AI SQL Assistant supports SQL dialects (MySQL, PostgreSQL, SQLite)
        </p>
      );
    }
    if (!config) {
      return <p className={`ai-notice${configError ? ' ai-error' : ''}`}>{configError || 'Loading…'}</p>;
    }
    if (!provider) {
      return (
        <div className="ai-notice" data-testid="ai-setup">
          {config.loadError && <p className="ai-error">{config.loadError}</p>}
          <p>Choose an AI provider and model, then click Active, to start using the assistant.</p>
          <button type="button" className="ai-btn ai-btn-primary" data-testid="ai-open-settings" onClick={props.onOpenSettings}>
            Open AI Settings
          </button>
        </div>
      );
    }
    return (
      <>
        {(config.loadError || configError) && <p className="ai-notice ai-error">{config.loadError || configError}</p>}
        <div
          className="ai-attach"
          onBlur={(e) => {
            // Focus may move within the bar: to the list or a chip
            if (!e.currentTarget.contains(e.relatedTarget)) setSearching(false);
          }}
        >
          <div className="ai-attach-head">
            <span>Attached tables</span>
            <span data-testid="ai-table-count">
              {attached.length}/{MAX_TABLES}
            </span>
          </div>
          {attached.length > 0 && (
            <div className="ai-chips">
              {attached.map((table) => (
                <span key={table} className="ai-chip">
                  {table}
                  <button type="button" aria-label={`Remove ${table}`} onClick={() => setAttached((all) => all.filter((t) => t !== table))}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            ref={searchRef}
            type="search"
            className="ai-input"
            data-testid="ai-table-search"
            aria-label="Add table"
            placeholder={full ? `Limit of ${MAX_TABLES} reached` : 'Add table…'}
            disabled={full}
            role="combobox"
            aria-expanded={options.length > 0}
            aria-controls="ai-table-options"
            aria-activedescendant={highlighted >= 0 ? `ai-table-option-${highlighted}` : undefined}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setActiveOption(-1);
            }}
            onFocus={() => setSearching(true)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearch('');
                setSearching(false);
                setActiveOption(-1);
              } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length > 0) {
                e.preventDefault();
                const step = e.key === 'ArrowDown' ? 1 : -1;
                setActiveOption((highlighted + step + options.length) % options.length);
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && options.length > 0) {
                // The highlighted table, else the first match of what is typed
                e.preventDefault();
                attachTable(options[highlighted >= 0 ? highlighted : 0]);
              }
            }}
          />
          {options.length > 0 && (
            <ul className="ai-options" id="ai-table-options" role="listbox" aria-label="Tables">
              {options.map((table, i) => (
                <li key={table} role="presentation">
                  <button
                    type="button"
                    id={`ai-table-option-${i}`}
                    role="option"
                    aria-selected={i === highlighted}
                    className={i === highlighted ? 'active' : undefined}
                    aria-label={`Attach ${table}`}
                    tabIndex={-1}
                    ref={i === highlighted ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => attachTable(table)}
                  >
                    {table}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {earlier && (
          <p className="ai-summary-hint ai-muted" title={earlier}>
            Earlier turns summarized
          </p>
        )}

        <div className="ai-feed" ref={feedRef}>
          {cards.map((card) => {
            const response = card.response;
            if (card.marker) {
              return (
                <p key={card.id} className="ai-marker ai-muted">
                  AI settings changed: new conversation
                </p>
              );
            }
            return (
              <article key={card.id} className="ai-card" data-testid="ai-card">
                <h3 className="ai-card-mode">{MODE_LABEL[card.mode]}</h3>
                {card.userText && <p className="ai-card-user">{card.userText}</p>}
                {card.status === 'waiting' && (
                  <p className="ai-muted">{card.summarizing ? 'Summarizing earlier turns…' : 'Waiting for the answer…'}</p>
                )}
                {card.status === 'stopped' && <p className="ai-muted">Stopped</p>}
                {card.status === 'error' && <p className="ai-error">{card.error}</p>}
                {response?.explanation && <p className="ai-card-text">{richText(response.explanation)}</p>}
                {!!response?.suggestions?.length && (
                  <ul className="ai-suggestions">
                    {response.suggestions.map((s, i) => (
                      <li key={i} className="ai-card-text">
                        {richText(s)}
                      </li>
                    ))}
                  </ul>
                )}
                {response?.sql && (
                  <>
                    {response.isWriteOrDestructive && (
                      <div className="ai-write-badge" data-testid="ai-write-badge">
                        Write / destructive SQL — review before running
                      </div>
                    )}
                    <div className="ai-sql-box">
                      <pre className="ai-pre">{response.sql}</pre>
                      <button
                        type="button"
                        className="ai-icon-btn ai-sql-copy"
                        data-testid="ai-copy"
                        aria-label="Copy SQL"
                        title={copiedId === `${card.id}:sql` ? 'Copied' : 'Copy SQL'}
                        onClick={() => copyText(`${card.id}:sql`, response.sql!)}
                      >
                        {copiedId === `${card.id}:sql` ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                      </button>
                    </div>
                    {applyButtons(card, response.sql, response)}
                  </>
                )}
                {response && !response.sql && <div className="ai-card-actions">{copyAnswerButton(card, response)}</div>}
              </article>
            );
          })}
        </div>

        <div className="ai-compose">
          <textarea
            className="ai-input"
            data-testid="ai-prompt"
            aria-label="Ask the assistant"
            placeholder="Describe the query you need (Enter to send, Shift+Enter for a new line)"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              // Shift+Enter is a new line; Enter (or Ctrl+Enter) sends. Not while an IME is composing
              if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              sendPrompt();
            }}
          />
          {sessionId === '' && <p className="ai-muted">Connect to a database first.</p>}
          {previewError && <p className="ai-error">{previewError}</p>}
          {modelError && (
            <p className="ai-error" data-testid="ai-model-error">
              {modelError}
            </p>
          )}
          <div className="ai-compose-actions">
            <button
              type="button"
              className="ai-btn"
              data-testid="ai-explain"
              title="Explain the statement at the cursor and suggest how to make it faster"
              disabled={!ready}
              onClick={explain}
            >
              Explain
            </button>
            <button type="button" className="ai-btn" data-testid="ai-preview" disabled={!canSend} onClick={() => void previewPayload()}>
              Preview Payload
            </button>
            {provider && (
              <button
                type="button"
                className={`ai-think-toggle${provider.thinking === 'off' ? '' : ' on'}`}
                data-testid="ai-think-toggle"
                aria-pressed={provider.thinking !== 'off'}
                title={
                  thinkError ||
                  (provider.thinking === 'off'
                    ? 'Think is off: the model answers without thinking first (faster). Click to turn it on'
                    : 'Think is on: the model may think before it answers. Click to turn it off for faster answers')
                }
                onClick={() => toggleThink(provider.id, provider.thinking === 'off')}
              >
                Think
              </button>
            )}
            {busy ? (
              <button
                type="button"
                className="ai-btn ai-btn-primary ai-send"
                data-testid="ai-stop"
                aria-label="Stop"
                title="Stop"
                onClick={stop}
              >
                <Square size={14} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="ai-btn ai-btn-primary ai-send"
                data-testid="ai-send"
                aria-label="Send"
                title="Send (Enter)"
                disabled={!canSend}
                onClick={sendPrompt}
              >
                <SendHorizontal size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </>
    );
  };

  return (
    <aside className="ai-panel" data-testid="ai-panel" aria-label="AI Assistant" hidden={hidden} style={{ width }}>
      <div
        className="ai-resize-handle"
        data-testid="ai-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the AI Assistant"
        aria-valuenow={width}
        aria-valuemin={WIDTH_MIN}
        aria-valuemax={WIDTH_MAX}
        tabIndex={0}
        title="Drag to resize; double-click for the default width"
        onPointerDown={startResize}
        onDoubleClick={() => keepWidth(WIDTH_DEFAULT)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          keepWidth(width + (e.key === 'ArrowLeft' ? 40 : -40));
        }}
      />
      <header className="ai-header">
        <h2>AI Assistant</h2>
        {provider &&
          (headerModels?.providerId === provider.id && headerModels.models ? (
            <select
              ref={modelPicker}
              className={`ai-badge ai-model-select${provider.kind === 'external' ? ' ai-badge-external' : ''}`}
              data-testid="ai-model-select"
              aria-label="Model"
              title={`${provider.name}: choose the model to use`}
              value={config?.settings.model ?? ''}
              onChange={(e) => void switchModel(provider.id, e.target.value)}
            >
              {[...new Set([config?.settings.model ?? '', ...headerModels.models].filter(Boolean))].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <button
              type="button"
              className={`ai-badge ai-badge-btn${provider.kind === 'external' ? ' ai-badge-external' : ''}`}
              data-testid="ai-badge"
              title={`${provider.name} · ${config?.settings.model}${provider.kind === 'external' ? ' (external)' : ''}: click to change the model`}
              disabled={headerModels?.providerId === provider.id && headerModels.loading}
              onClick={() => void loadModels(provider.id)}
            >
              {headerModels?.providerId === provider.id && headerModels.loading
                ? 'Loading models…'
                : `${provider.name} · ${config?.settings.model}`}
            </button>
          ))}
        <button
          type="button"
          className="ai-icon-btn"
          data-testid="ai-new-chat"
          aria-label="New chat"
          title="New chat"
          disabled={cards.length === 0}
          onClick={() => {
            stop();
            convRef.current = newConversation(here);
            setCards([]);
          }}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <button type="button" className="ai-icon-btn" aria-label="AI Settings" title="AI Settings" onClick={props.onOpenSettings}>
          <Settings size={15} aria-hidden="true" />
        </button>
        <button type="button" className="ai-icon-btn" aria-label="Close AI Assistant" title="Close" onClick={props.onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      {renderBody()}
      {ack && (
        <AiExternalAckModal
          preview={ack}
          onContinue={() => jobRef.current?.answerAck?.(true)}
          onCancel={() => jobRef.current?.answerAck?.(false)}
        />
      )}
      {preview && <AiPayloadPreviewDialog preview={preview} note={previewNote} onClose={dropPreview} />}
    </aside>
  );
};
