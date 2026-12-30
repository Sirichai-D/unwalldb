import React, { useState, useEffect } from 'react';
import {
  Layers,
  Code2,
  Zap,
  CalendarClock,
  GitBranch,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Play,
  Eye,
} from 'lucide-react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type {
  AggregationRunResult,
  AggregationStage,
  AggregationStageOperator,
  EventDefinition,
  RoutineDefinition,
  RoutineExecuteResult,
  RoutineParam,
  TriggerDefinition,
  ViewDefinition,
} from '../../../shared/types/server-objects';
import { ConfirmDialog, DialogShell, useSessionLabel } from '../common';
import { DefinitionEditor, useIsProduction } from './DefinitionEditor';
import './server-objects.css';

export interface ServerObjectsModalProps {
  isOpen: boolean;
  sessionId: string;
  database?: string;
  dialect?: DatabaseDialect;
  initialTab?: 'views' | 'routines' | 'triggers' | 'events' | 'mongo-agg';
  /** An existing view, routine or trigger of that tab: its code is opened for editing */
  objectName?: string;
  /** PostgreSQL schema the New forms start on */
  schema?: string;
  onClose: () => void;
}

type ObjectTab = 'views' | 'routines' | 'triggers' | 'events' | 'aggregation';

interface StatusBannerState {
  type: 'success' | 'error';
  message: string;
}

const AGGREGATION_OPERATORS: AggregationStageOperator[] = [
  '$match',
  '$group',
  '$project',
  '$sort',
  '$limit',
  '$lookup',
];

function parseRoutineArgs(rawInput: string): unknown[] {
  const trimmed = rawInput.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through to comma-separated parsing
    }
  }

  return trimmed.split(',').map((part) => {
    const item = part.trim();
    if (item === '') return '';
    try {
      return JSON.parse(item);
    } catch {
      return item;
    }
  });
}

export const ServerObjectsModal: React.FC<ServerObjectsModalProps> = ({
  isOpen,
  sessionId,
  database = '',
  dialect = 'mysql',
  initialTab,
  objectName,
  schema: initialSchema,
  onClose,
}) => {
  const resolveInitialTab = (): ObjectTab => {
    if (initialTab === 'mongo-agg') return 'aggregation';
    if (initialTab) return initialTab;
    return dialect === 'mongodb' ? 'aggregation' : 'views';
  };
  const [activeTab, setActiveTab] = useState<ObjectTab>(resolveInitialTab);
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [confirmDropView, setConfirmDropView] = useState<boolean>(false);
  const sessionLabel = useSessionLabel();
  const [ddlPreview, setDdlPreview] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<StatusBannerState | null>(null);
  const [availableTables, setAvailableTables] = useState<string[]>([]);

  // Views state
  const [viewName, setViewName] = useState<string>('');
  const [viewOrReplace, setViewOrReplace] = useState<boolean>(true);
  const [viewCheckOption, setViewCheckOption] = useState<'NONE' | 'CASCADED' | 'LOCAL'>('NONE');
  const [viewSelectSql, setViewSelectSql] = useState<string>('');

  // Routines state
  const [routineKind, setRoutineKind] = useState<'procedure' | 'function'>('procedure');
  const [routineName, setRoutineName] = useState<string>('');
  const [routineReturnType, setRoutineReturnType] = useState<string>('INT');
  const [routineSecurity, setRoutineSecurity] = useState<'DEFINER' | 'INVOKER'>('DEFINER');
  const [routineDeterministic, setRoutineDeterministic] = useState<boolean>(false);
  const [routineOrReplace, setRoutineOrReplace] = useState<boolean>(false);
  const [routineParams, setRoutineParams] = useState<RoutineParam[]>([]);
  const [routineBodySql, setRoutineBodySql] = useState<string>('');
  const [routineArgsInput, setRoutineArgsInput] = useState<string>('');
  const [routineExecResult, setRoutineExecResult] = useState<RoutineExecuteResult | null>(null);

  // Triggers state
  const [triggerName, setTriggerName] = useState<string>('');
  const [triggerTableName, setTriggerTableName] = useState<string>('');
  const [triggerTiming, setTriggerTiming] = useState<'BEFORE' | 'AFTER' | 'INSTEAD OF'>('BEFORE');
  const [triggerEvent, setTriggerEvent] = useState<'INSERT' | 'UPDATE' | 'DELETE'>('INSERT');
  const [triggerBodySql, setTriggerBodySql] = useState<string>('');
  const [triggerOrReplace, setTriggerOrReplace] = useState<boolean>(false);
  const isProduction = useIsProduction(sessionId);
  // "Or replace" drops what exists: on production it is asked first
  const [confirmReplace, setConfirmReplace] = useState<{ text: string; apply: () => void } | null>(null);
  const applyAsking = (replace: boolean, target: string, apply: () => void) =>
    replace && isProduction
      ? setConfirmReplace({ text: `Replace "${target}" on a PRODUCTION connection, if it exists?`, apply })
      : apply();

  // Events state
  const [eventName, setEventName] = useState<string>('');
  const [eventScheduleType, setEventScheduleType] = useState<'AT' | 'EVERY'>('EVERY');
  const [eventScheduleValue, setEventScheduleValue] = useState<string>('1 DAY');
  const [eventStatus, setEventStatus] = useState<'ENABLE' | 'DISABLE'>('ENABLE');
  const [eventBodySql, setEventBodySql] = useState<string>('');

  // MongoDB Aggregation state
  const [aggCollection, setAggCollection] = useState<string>('');
  const [aggStages, setAggStages] = useState<AggregationStage[]>([
    { id: 'stage-1', operator: '$match', expressionJson: '{}', enabled: true },
  ]);
  const [aggResult, setAggResult] = useState<AggregationRunResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(resolveInitialTab());
      setStatusBanner(null);
      setDdlPreview('');
      setRoutineExecResult(null);
      setAggResult(null);
      setIsBusy(false);
    }
  }, [isOpen, dialect, initialTab]);

  useEffect(() => {
    if (!isOpen || !sessionId || !database || !window.unwalldbApi?.table?.listObjects) {
      setAvailableTables([]);
      return;
    }
    let cancelled = false;
    void window.unwalldbApi.table
      .listObjects(sessionId, database)
      .then((objs) => {
        if (cancelled) return;
        setAvailableTables(
          objs
            .filter((o) => o.kind === 'table' || o.kind === 'collection')
            .map((o) => o.name)
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, sessionId, database]);

  const [schemas, setSchemas] = useState<string[]>([]);
  const [schema, setSchema] = useState<string>(initialSchema || 'public');

  useEffect(() => {
    if (!isOpen || dialect !== 'postgres' || !sessionId || !window.unwalldbApi?.query?.execute) return;
    let cancelled = false;
    void window.unwalldbApi.query
      .execute({
        sessionId,
        database: database || undefined,
        sql: `SELECT nspname AS name FROM pg_namespace WHERE nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%' ORDER BY nspname;`,
      })
      .then((res) => {
        if (cancelled) return;
        // a dot would be read as the end of the schema's name
        const names = (res.results?.[0]?.rows ?? []).map((r: any) => String(r.name)).filter((n) => !n.includes('.'));
        if (!names.length) return;
        setSchemas(names);
        setSchema((picked) => (names.includes(picked) ? picked : names.includes('public') ? 'public' : names[0]));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, dialect, sessionId, database]);

  // until a schema is known, a name is left to search_path rather than given an assumed one
  const schemaKnown = schemas.length > 0 || Boolean(initialSchema);

  /** `schema.name` on PostgreSQL; a name that brings its own schema, or an empty one, stays as typed */
  const qualify = (name: string) => {
    const typed = name.trim();
    return dialect === 'postgres' && schemaKnown && typed && !typed.includes('.') ? `${schema}.${typed}` : typed;
  };

  const objectsApi = window.unwalldbApi?.objects;
  const definitionKind =
    initialTab === 'views' ? 'view' : initialTab === 'routines' ? 'routine' : initialTab === 'triggers' ? 'trigger' : null;
  const showDefinition = Boolean(objectName && definitionKind && activeTab === initialTab);

  const buildViewDef = (): ViewDefinition => ({
    name: qualify(viewName),
    database: database || undefined,
    selectSql: viewSelectSql,
    orReplace: viewOrReplace,
    checkOption: viewCheckOption,
  });

  const buildRoutineDef = (): RoutineDefinition => ({
    kind: routineKind,
    name: qualify(routineName),
    database: database || undefined,
    parameters: routineParams,
    returnType: routineKind === 'function' ? routineReturnType.trim() || 'TEXT' : undefined,
    bodySql: routineBodySql,
    deterministic: routineDeterministic,
    security: routineSecurity,
    orReplace: routineOrReplace,
  });

  const buildTriggerDef = (): TriggerDefinition => ({
    name: triggerName.trim(),
    tableName: qualify(triggerTableName),
    database: database || undefined,
    timing: triggerTiming,
    event: triggerEvent,
    bodySql: triggerBodySql,
    orReplace: triggerOrReplace,
  });

  const buildEventDef = (): EventDefinition => ({
    name: eventName.trim(),
    database: database || undefined,
    scheduleType: eventScheduleType,
    scheduleValue: eventScheduleValue.trim(),
    status: eventStatus,
    bodySql: eventBodySql,
  });

  // View handlers
  const handlePreviewView = async () => {
    if (!objectsApi?.generateViewDDL) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.generateViewDDL(dialect, buildViewDef());
      if (res.success) {
        setDdlPreview(res.sql);
      } else {
        setStatusBanner({ type: 'error', message: res.error || 'Failed to generate View DDL.' });
      }
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyView = async () => {
    if (!objectsApi?.applyView || !sessionId) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.applyView(sessionId, buildViewDef());
      if (res.sqlExecuted) setDdlPreview(res.sqlExecuted);
      setStatusBanner(
        res.success
          ? { type: 'success', message: `View applied successfully in ${res.executionTimeMs}ms.` }
          : { type: 'error', message: res.error || 'Failed to apply View.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleDropView = async () => {
    setConfirmDropView(false);
    if (!objectsApi?.dropObject || !sessionId || !viewName.trim()) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.dropObject(sessionId, 'view', qualify(viewName), database || undefined);
      if (res.sqlExecuted) setDdlPreview(res.sqlExecuted);
      setStatusBanner(
        res.success
          ? { type: 'success', message: `View "${qualify(viewName)}" dropped in ${res.executionTimeMs}ms.` }
          : { type: 'error', message: res.error || 'Failed to drop View.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  // Routine handlers
  const handleAddParam = () => {
    setRoutineParams((prev) => [...prev, { mode: 'IN', name: `param_${prev.length + 1}`, type: 'INT' }]);
  };

  const handleUpdateParam = (idx: number, patch: Partial<RoutineParam>) => {
    setRoutineParams((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
  };

  const handleRemoveParam = (idx: number) => {
    setRoutineParams((prev) => prev.filter((_, i) => i !== idx));
  };

  const handlePreviewRoutine = async () => {
    if (!objectsApi?.generateRoutineDDL) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.generateRoutineDDL(dialect, buildRoutineDef());
      if (res.success) {
        setDdlPreview(res.sql);
      } else {
        setStatusBanner({ type: 'error', message: res.error || 'Failed to generate Routine DDL.' });
      }
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyRoutine = async () => {
    if (!objectsApi?.applyRoutine || !sessionId) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.applyRoutine(sessionId, buildRoutineDef());
      if (res.sqlExecuted) setDdlPreview(res.sqlExecuted);
      setStatusBanner(
        res.success
          ? { type: 'success', message: `Routine applied successfully in ${res.executionTimeMs}ms.` }
          : { type: 'error', message: res.error || 'Failed to apply Routine.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleExecuteRoutine = async () => {
    if (!objectsApi?.executeRoutine || !sessionId) return;
    setIsBusy(true);
    setStatusBanner(null);
    setRoutineExecResult(null);
    try {
      const args = parseRoutineArgs(routineArgsInput);
      const res = await objectsApi.executeRoutine({
        sessionId,
        database: database || undefined,
        kind: routineKind,
        name: qualify(routineName),
        args,
      });
      setRoutineExecResult(res);
      if (res.sqlExecuted) setDdlPreview(res.sqlExecuted);
      setStatusBanner(
        res.success
          ? {
              type: 'success',
              message: `Executed ${routineKind} "${routineName.trim()}" (${res.rows.length} row(s), ${res.executionTimeMs}ms).`,
            }
          : { type: 'error', message: res.error || 'Failed to execute Routine.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  // Trigger handlers
  const handlePreviewTrigger = async () => {
    if (!objectsApi?.generateTriggerDDL) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.generateTriggerDDL(dialect, buildTriggerDef());
      if (res.success) {
        setDdlPreview(res.sql);
      } else {
        setStatusBanner({ type: 'error', message: res.error || 'Failed to generate Trigger DDL.' });
      }
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyTrigger = async () => {
    if (!objectsApi?.applyTrigger || !sessionId) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.applyTrigger(sessionId, buildTriggerDef());
      if (res.sqlExecuted) setDdlPreview(res.sqlExecuted);
      setStatusBanner(
        res.success
          ? { type: 'success', message: `Trigger applied successfully in ${res.executionTimeMs}ms.` }
          : { type: 'error', message: res.error || 'Failed to apply Trigger.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  // Event handlers
  const handlePreviewEvent = async () => {
    if (!objectsApi?.generateEventDDL) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.generateEventDDL(dialect, buildEventDef());
      if (res.success) {
        setDdlPreview(res.sql);
      } else {
        setStatusBanner({ type: 'error', message: res.error || 'Failed to generate Event DDL.' });
      }
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyEvent = async () => {
    if (!objectsApi?.applyEvent || !sessionId) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.applyEvent(sessionId, buildEventDef());
      if (res.sqlExecuted) setDdlPreview(res.sqlExecuted);
      setStatusBanner(
        res.success
          ? { type: 'success', message: `Event applied successfully in ${res.executionTimeMs}ms.` }
          : { type: 'error', message: res.error || 'Failed to apply Event.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  // Aggregation handlers
  const handleAddStage = () => {
    setAggStages((prev) => [
      ...prev,
      {
        id: `stage-${Date.now()}-${prev.length + 1}`,
        operator: '$match',
        expressionJson: '{}',
        enabled: true,
      },
    ]);
  };

  const handleUpdateStage = (idx: number, patch: Partial<AggregationStage>) => {
    setAggStages((prev) => prev.map((st, i) => (i === idx ? { ...st, ...patch } : st)));
  };

  const handleMoveStage = (idx: number, direction: -1 | 1) => {
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= aggStages.length) return;
    setAggStages((prev) => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
  };

  const handleRemoveStage = (idx: number) => {
    setAggStages((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleRunAggregation = async (upToStageIndex?: number) => {
    if (!objectsApi?.runAggregation || !sessionId) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await objectsApi.runAggregation({
        sessionId,
        database: database || undefined,
        collection: aggCollection.trim(),
        stages: aggStages,
        ...(typeof upToStageIndex === 'number' ? { upToStageIndex } : {}),
      });
      setAggResult(res);
      setStatusBanner(
        res.success
          ? {
              type: 'success',
              message:
                typeof upToStageIndex === 'number'
                  ? `Previewed up to Stage ${upToStageIndex + 1}: ${res.rows.length} document(s) in ${res.executionTimeMs}ms.`
                  : `Pipeline executed (${res.stageCount} stage(s)): ${res.rows.length} document(s) in ${res.executionTimeMs}ms.`,
            }
          : { type: 'error', message: res.error || 'Aggregation pipeline failed.' }
      );
    } catch (err: any) {
      setStatusBanner({ type: 'error', message: err?.message || String(err) });
    } finally {
      setIsBusy(false);
    }
  };

  const execRowColumns =
    routineExecResult && routineExecResult.rows.length > 0
      ? Object.keys(routineExecResult.rows[0])
      : [];

  return (
    <>
    <DialogShell
      isOpen={isOpen}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Layers size={16} />
          Server Objects &amp; Aggregation Designer
          <span className="obj-dialect-badge">{dialect}</span>
        </span>
      }
      titleId="server-objects-modal-title"
      size="lg"
      targetSummary={`Database: ${database || 'Active Connection'} (${dialect})`}
      isBusy={isBusy}
      allowBackdropClose={false}
      onRequestClose={() => {
        if (!isBusy) onClose();
      }}
      dataTestId="server-objects-modal"
      closeButtonTestId="obj-close-btn"
      footer={
        <button type="button" className="obj-btn" onClick={onClose} disabled={isBusy}>
          Close
        </button>
      }
    >
      <datalist id="obj-tables-datalist">
        {availableTables.map((t) => (
          // on PostgreSQL a bare name takes the picked schema, so a public table is suggested in full
          <option key={t} value={dialect === 'postgres' && !t.includes('.') ? `public.${t}` : t} />
        ))}
      </datalist>

        <div className="obj-tabs-bar" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'views'}
            className={`obj-tab-btn ${activeTab === 'views' ? 'active' : ''}`}
            onClick={() => setActiveTab('views')}
            data-testid="obj-tab-views"
          >
            <Eye size={14} /> Views
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'routines'}
            className={`obj-tab-btn ${activeTab === 'routines' ? 'active' : ''}`}
            onClick={() => setActiveTab('routines')}
            data-testid="obj-tab-routines"
          >
            <Code2 size={14} /> Routines
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'triggers'}
            className={`obj-tab-btn ${activeTab === 'triggers' ? 'active' : ''}`}
            onClick={() => setActiveTab('triggers')}
            data-testid="obj-tab-triggers"
          >
            <Zap size={14} /> Triggers
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'events'}
            className={`obj-tab-btn ${activeTab === 'events' ? 'active' : ''}`}
            onClick={() => setActiveTab('events')}
            data-testid="obj-tab-events"
          >
            <CalendarClock size={14} /> Events
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'aggregation'}
            className={`obj-tab-btn ${activeTab === 'aggregation' ? 'active' : ''}`}
            onClick={() => setActiveTab('aggregation')}
            data-testid="obj-tab-aggregation"
          >
            <GitBranch size={14} /> MongoDB Aggregation
          </button>
        </div>

        {dialect === 'postgres' &&
          schemaKnown &&
          !showDefinition &&
          (activeTab === 'views' || activeTab === 'routines' || activeTab === 'triggers') && (
            <div className="obj-field">
              <label htmlFor="obj-schema">Schema</label>
              <select
                id="obj-schema"
                className="obj-select"
                value={schema}
                onChange={(e) => setSchema(e.target.value)}
                data-testid="obj-schema-select"
              >
                {(schemas.length ? schemas : [schema]).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          )}

        {objectName && definitionKind && (
          // hidden, not unmounted, on another tab: typed code stays
          <div hidden={!showDefinition}>
            <DefinitionEditor
              key={`${sessionId}/${database}/${objectName}`}
              sessionId={sessionId}
              database={database}
              kind={definitionKind}
              name={objectName}
            />
          </div>
        )}

        {activeTab === 'views' && !showDefinition && (
          <div className="obj-form-grid" data-testid="obj-panel-views">
            <div className="obj-two-col">
              <div className="obj-field">
                <label htmlFor="obj-view-name">View Name</label>
                <input
                  id="obj-view-name"
                  className="obj-input"
                  value={viewName}
                  onChange={(e) => setViewName(e.target.value)}
                  placeholder="active_users_view"
                  data-testid="obj-view-name-input"
                />
              </div>
              <div className="obj-field">
                <label htmlFor="obj-view-check">Check Option</label>
                <select
                  id="obj-view-check"
                  className="obj-select"
                  value={viewCheckOption}
                  onChange={(e) => setViewCheckOption(e.target.value as 'NONE' | 'CASCADED' | 'LOCAL')}
                  data-testid="obj-view-check-select"
                >
                  <option value="NONE">NONE</option>
                  <option value="CASCADED">CASCADED</option>
                  <option value="LOCAL">LOCAL</option>
                </select>
              </div>
            </div>

            <label className="obj-checkbox-row">
              <input
                type="checkbox"
                checked={viewOrReplace}
                onChange={(e) => setViewOrReplace(e.target.checked)}
                data-testid="obj-view-replace-checkbox"
              />
              CREATE OR REPLACE VIEW
            </label>

            <div className="obj-field">
              <label htmlFor="obj-view-sql">SELECT SQL</label>
              <textarea
                id="obj-view-sql"
                className="obj-textarea"
                value={viewSelectSql}
                onChange={(e) => setViewSelectSql(e.target.value)}
                data-testid="obj-view-sql-input"
              />
            </div>

            <div className="obj-actions-row">
              <button
                type="button"
                className="obj-btn"
                disabled={isBusy}
                onClick={handlePreviewView}
                data-testid="obj-view-preview-btn"
              >
                Generate DDL Preview
              </button>
              <button
                type="button"
                className="obj-btn obj-btn-primary"
                disabled={isBusy || !viewName.trim()}
                onClick={() => applyAsking(viewOrReplace, qualify(viewName), () => void handleApplyView())}
                data-testid="obj-view-apply-btn"
              >
                Apply View
              </button>
              <button
                type="button"
                className="obj-btn obj-btn-danger"
                disabled={isBusy || !viewName.trim()}
                onClick={() => viewName.trim() && setConfirmDropView(true)}
                data-testid="obj-view-drop-btn"
              >
                Drop View
              </button>
            </div>
          </div>
        )}

        {activeTab === 'routines' && !showDefinition && (
          <div className="obj-form-grid" data-testid="obj-panel-routines">
            <div className="obj-three-col">
              <div className="obj-field">
                <label htmlFor="obj-routine-kind">Kind</label>
                <select
                  id="obj-routine-kind"
                  className="obj-select"
                  value={routineKind}
                  onChange={(e) => setRoutineKind(e.target.value as 'procedure' | 'function')}
                  data-testid="obj-routine-kind-select"
                >
                  <option value="procedure">Procedure</option>
                  <option value="function">Function</option>
                </select>
              </div>
              <div className="obj-field">
                <label htmlFor="obj-routine-name">Routine Name</label>
                <input
                  id="obj-routine-name"
                  className="obj-input"
                  value={routineName}
                  onChange={(e) => setRoutineName(e.target.value)}
                  placeholder="calc_total"
                  data-testid="obj-routine-name-input"
                />
              </div>
              <div className="obj-field">
                <label htmlFor="obj-routine-security">Security</label>
                <select
                  id="obj-routine-security"
                  className="obj-select"
                  value={routineSecurity}
                  onChange={(e) => setRoutineSecurity(e.target.value as 'DEFINER' | 'INVOKER')}
                  data-testid="obj-routine-security-select"
                >
                  <option value="DEFINER">DEFINER</option>
                  <option value="INVOKER">INVOKER</option>
                </select>
              </div>
            </div>

            <div className="obj-two-col">
              {routineKind === 'function' && (
                <div className="obj-field">
                  <label htmlFor="obj-routine-return">Return Type</label>
                  <input
                    id="obj-routine-return"
                    className="obj-input"
                    value={routineReturnType}
                    onChange={(e) => setRoutineReturnType(e.target.value)}
                    placeholder="INT"
                    data-testid="obj-routine-return-input"
                  />
                </div>
              )}
              <div className="obj-actions-row">
                <label className="obj-checkbox-row">
                  <input
                    type="checkbox"
                    checked={routineDeterministic}
                    onChange={(e) => setRoutineDeterministic(e.target.checked)}
                    data-testid="obj-routine-deterministic-checkbox"
                  />
                  DETERMINISTIC
                </label>
                <label className="obj-checkbox-row">
                  <input
                    type="checkbox"
                    checked={routineOrReplace}
                    onChange={(e) => setRoutineOrReplace(e.target.checked)}
                    data-testid="obj-routine-replace-checkbox"
                  />
                  OR REPLACE
                </label>
              </div>
            </div>

            <div className="obj-section-box">
              <div className="obj-section-header">
                <span>Parameters ({routineParams.length})</span>
                <button
                  type="button"
                  className="obj-btn obj-btn-sm"
                  onClick={handleAddParam}
                  data-testid="obj-routine-add-param-btn"
                >
                  <Plus size={12} /> Add Parameter
                </button>
              </div>
              {routineParams.map((param, idx) => (
                <div key={idx} className="obj-param-row" data-testid={`obj-routine-param-row-${idx}`}>
                  <select
                    className="obj-select"
                    value={param.mode}
                    onChange={(e) =>
                      handleUpdateParam(idx, { mode: e.target.value as 'IN' | 'OUT' | 'INOUT' })
                    }
                    data-testid={`obj-routine-param-mode-${idx}`}
                  >
                    <option value="IN">IN</option>
                    <option value="OUT">OUT</option>
                    <option value="INOUT">INOUT</option>
                  </select>
                  <input
                    className="obj-input"
                    value={param.name}
                    placeholder="name"
                    onChange={(e) => handleUpdateParam(idx, { name: e.target.value })}
                    data-testid={`obj-routine-param-name-${idx}`}
                  />
                  <input
                    className="obj-input"
                    value={param.type}
                    placeholder="INT / VARCHAR(64)"
                    onChange={(e) => handleUpdateParam(idx, { type: e.target.value })}
                    data-testid={`obj-routine-param-type-${idx}`}
                  />
                  <button
                    type="button"
                    className="obj-btn obj-btn-sm obj-btn-danger"
                    aria-label="Remove parameter"
                    onClick={() => handleRemoveParam(idx)}
                    data-testid={`obj-routine-remove-param-${idx}`}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>

            <div className="obj-field">
              <label htmlFor="obj-routine-body">Body SQL</label>
              <textarea
                id="obj-routine-body"
                className="obj-textarea"
                value={routineBodySql}
                onChange={(e) => setRoutineBodySql(e.target.value)}
                data-testid="obj-routine-body-input"
              />
            </div>

            <div className="obj-actions-row">
              <button
                type="button"
                className="obj-btn"
                disabled={isBusy}
                onClick={handlePreviewRoutine}
                data-testid="obj-routine-preview-btn"
              >
                Generate DDL
              </button>
              <button
                type="button"
                className="obj-btn obj-btn-primary"
                disabled={isBusy || !routineName.trim()}
                onClick={() => applyAsking(routineOrReplace, qualify(routineName), () => void handleApplyRoutine())}
                data-testid="obj-routine-apply-btn"
              >
                Apply Routine
              </button>
            </div>

            <div className="obj-section-box">
              <div className="obj-section-header">
                <span>Execute Routine</span>
              </div>
              <div className="obj-actions-row">
                <input
                  className="obj-input"
                  style={{ flex: 1 }}
                  value={routineArgsInput}
                  onChange={(e) => setRoutineArgsInput(e.target.value)}
                  placeholder='Arguments: e.g. 42, "alice" or [42, "alice"]'
                  data-testid="obj-routine-args-input"
                />
                <button
                  type="button"
                  className="obj-btn obj-btn-primary"
                  disabled={isBusy || !routineName.trim()}
                  onClick={handleExecuteRoutine}
                  data-testid="obj-routine-execute-btn"
                >
                  <Play size={12} /> Execute Routine
                </button>
              </div>
              {routineExecResult && (
                <div data-testid="obj-routine-exec-result">
                  {routineExecResult.rows.length > 0 ? (
                    <table className="obj-exec-table">
                      <thead>
                        <tr>
                          {execRowColumns.map((col) => (
                            <th key={col}>{col}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {routineExecResult.rows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            {execRowColumns.map((col) => (
                              <td key={col}>
                                {typeof row[col] === 'object' && row[col] !== null
                                  ? JSON.stringify(row[col])
                                  : String(row[col] ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div style={{ fontSize: 12, color: '#aaaaaa' }}>
                      No rows returned ({routineExecResult.executionTimeMs}ms).
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'triggers' && !showDefinition && (
          <div className="obj-form-grid" data-testid="obj-panel-triggers">
            <div className="obj-two-col">
              <div className="obj-field">
                <label htmlFor="obj-trigger-name">Trigger Name</label>
                <input
                  id="obj-trigger-name"
                  className="obj-input"
                  value={triggerName}
                  onChange={(e) => setTriggerName(e.target.value)}
                  placeholder="trg_users_audit"
                  data-testid="obj-trigger-name-input"
                />
              </div>
              <div className="obj-field">
                <label htmlFor="obj-trigger-table">Table Name</label>
                <input
                  id="obj-trigger-table"
                  className="obj-input"
                  value={triggerTableName}
                  onChange={(e) => setTriggerTableName(e.target.value)}
                  placeholder="users"
                  data-testid="obj-trigger-table-input"
                />
              </div>
            </div>

            <div className="obj-two-col">
              <div className="obj-field">
                <label htmlFor="obj-trigger-timing">Timing</label>
                <select
                  id="obj-trigger-timing"
                  className="obj-select"
                  value={triggerTiming}
                  onChange={(e) =>
                    setTriggerTiming(e.target.value as 'BEFORE' | 'AFTER' | 'INSTEAD OF')
                  }
                  data-testid="obj-trigger-timing-select"
                >
                  <option value="BEFORE">BEFORE</option>
                  <option value="AFTER">AFTER</option>
                  <option value="INSTEAD OF">INSTEAD OF</option>
                </select>
              </div>
              <div className="obj-field">
                <label htmlFor="obj-trigger-event">Event</label>
                <select
                  id="obj-trigger-event"
                  className="obj-select"
                  value={triggerEvent}
                  onChange={(e) => setTriggerEvent(e.target.value as 'INSERT' | 'UPDATE' | 'DELETE')}
                  data-testid="obj-trigger-event-select"
                >
                  <option value="INSERT">INSERT</option>
                  <option value="UPDATE">UPDATE</option>
                  <option value="DELETE">DELETE</option>
                </select>
              </div>
            </div>

            <div className="obj-field">
              <label htmlFor="obj-trigger-body">Trigger Body SQL</label>
              <textarea
                id="obj-trigger-body"
                className="obj-textarea"
                value={triggerBodySql}
                onChange={(e) => setTriggerBodySql(e.target.value)}
                data-testid="obj-trigger-body-input"
              />
            </div>

            <label className="obj-checkbox-row">
              <input
                type="checkbox"
                checked={triggerOrReplace}
                onChange={(e) => setTriggerOrReplace(e.target.checked)}
                data-testid="obj-trigger-replace-checkbox"
              />
              Replace an existing trigger of this name
            </label>

            <div className="obj-actions-row">
              <button
                type="button"
                className="obj-btn"
                disabled={isBusy}
                onClick={handlePreviewTrigger}
                data-testid="obj-trigger-preview-btn"
              >
                Generate DDL
              </button>
              <button
                type="button"
                className="obj-btn obj-btn-primary"
                disabled={isBusy || !triggerName.trim() || !triggerTableName.trim()}
                onClick={() => applyAsking(triggerOrReplace, `${triggerName.trim()} on ${qualify(triggerTableName)}`, () => void handleApplyTrigger())}
                data-testid="obj-trigger-apply-btn"
              >
                Apply Trigger
              </button>
            </div>
          </div>
        )}

        {activeTab === 'events' && (
          <div className="obj-form-grid" data-testid="obj-panel-events">
            <div className="obj-two-col">
              <div className="obj-field">
                <label htmlFor="obj-event-name">Scheduled Event Name (MySQL)</label>
                <input
                  id="obj-event-name"
                  className="obj-input"
                  value={eventName}
                  onChange={(e) => setEventName(e.target.value)}
                  placeholder="ev_cleanup_logs"
                  data-testid="obj-event-name-input"
                />
              </div>
              <div className="obj-field">
                <label htmlFor="obj-event-status">Status</label>
                <select
                  id="obj-event-status"
                  className="obj-select"
                  value={eventStatus}
                  onChange={(e) => setEventStatus(e.target.value as 'ENABLE' | 'DISABLE')}
                  data-testid="obj-event-status-select"
                >
                  <option value="ENABLE">ENABLE</option>
                  <option value="DISABLE">DISABLE</option>
                </select>
              </div>
            </div>

            <div className="obj-two-col">
              <div className="obj-field">
                <label htmlFor="obj-event-schedule-type">Schedule Type</label>
                <select
                  id="obj-event-schedule-type"
                  className="obj-select"
                  value={eventScheduleType}
                  onChange={(e) => setEventScheduleType(e.target.value as 'AT' | 'EVERY')}
                  data-testid="obj-event-schedule-type-select"
                >
                  <option value="EVERY">EVERY</option>
                  <option value="AT">AT</option>
                </select>
              </div>
              <div className="obj-field">
                <label htmlFor="obj-event-schedule-value">Schedule Value</label>
                <input
                  id="obj-event-schedule-value"
                  className="obj-input"
                  value={eventScheduleValue}
                  onChange={(e) => setEventScheduleValue(e.target.value)}
                  placeholder="1 DAY"
                  data-testid="obj-event-schedule-value-input"
                />
              </div>
            </div>

            <div className="obj-field">
              <label htmlFor="obj-event-body">Event Body SQL</label>
              <textarea
                id="obj-event-body"
                className="obj-textarea"
                value={eventBodySql}
                onChange={(e) => setEventBodySql(e.target.value)}
                data-testid="obj-event-body-input"
              />
            </div>

            <div className="obj-actions-row">
              <button
                type="button"
                className="obj-btn"
                disabled={isBusy}
                onClick={handlePreviewEvent}
                data-testid="obj-event-preview-btn"
              >
                Generate DDL
              </button>
              <button
                type="button"
                className="obj-btn obj-btn-primary"
                disabled={isBusy || !eventName.trim()}
                onClick={handleApplyEvent}
                data-testid="obj-event-apply-btn"
              >
                Apply Event
              </button>
            </div>
          </div>
        )}

        {activeTab === 'aggregation' && (
          <div className="obj-form-grid" data-testid="obj-panel-aggregation">
            <div className="obj-field">
              <label htmlFor="obj-agg-collection">Collection Name</label>
              <input
                id="obj-agg-collection"
                className="obj-input"
                value={aggCollection}
                onChange={(e) => setAggCollection(e.target.value)}
                placeholder="orders"
                data-testid="obj-agg-collection-input"
              />
            </div>

            <div className="obj-section-box">
              <div className="obj-section-header">
                <span>Pipeline Stages ({aggStages.length})</span>
                <button
                  type="button"
                  className="obj-btn obj-btn-sm"
                  onClick={handleAddStage}
                  data-testid="obj-agg-add-stage-btn"
                >
                  <Plus size={12} /> Add Stage
                </button>
              </div>

              {aggStages.map((stage, idx) => (
                <div
                  key={stage.id}
                  className={`obj-stage-card ${stage.enabled === false ? 'disabled' : ''}`}
                  data-testid={`obj-agg-stage-card-${idx}`}
                >
                  <div className="obj-stage-header">
                    <div className="obj-stage-controls">
                      <span style={{ fontSize: 12, fontWeight: 600 }}>Stage {idx + 1}</span>
                      <select
                        className="obj-select"
                        value={stage.operator}
                        onChange={(e) =>
                          handleUpdateStage(idx, {
                            operator: e.target.value as AggregationStageOperator,
                          })
                        }
                        data-testid={`obj-agg-stage-op-${idx}`}
                      >
                        {AGGREGATION_OPERATORS.map((op) => (
                          <option key={op} value={op}>
                            {op}
                          </option>
                        ))}
                      </select>
                      <label className="obj-checkbox-row" style={{ fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={stage.enabled !== false}
                          onChange={(e) => handleUpdateStage(idx, { enabled: e.target.checked })}
                          data-testid={`obj-agg-stage-enabled-${idx}`}
                        />
                        Enabled
                      </label>
                    </div>

                    <div className="obj-stage-controls">
                      <button
                        type="button"
                        className="obj-btn obj-btn-sm"
                        disabled={isBusy || !aggCollection.trim()}
                        onClick={() => handleRunAggregation(idx)}
                        data-testid={`obj-agg-preview-stage-${idx}`}
                      >
                        Preview up to Stage {idx + 1}
                      </button>
                      <button
                        type="button"
                        className="obj-btn obj-btn-sm"
                        disabled={idx === 0}
                        aria-label="Move stage up"
                        onClick={() => handleMoveStage(idx, -1)}
                        data-testid={`obj-agg-stage-up-${idx}`}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="obj-btn obj-btn-sm"
                        disabled={idx === aggStages.length - 1}
                        aria-label="Move stage down"
                        onClick={() => handleMoveStage(idx, 1)}
                        data-testid={`obj-agg-stage-down-${idx}`}
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        type="button"
                        className="obj-btn obj-btn-sm obj-btn-danger"
                        aria-label="Remove stage"
                        onClick={() => handleRemoveStage(idx)}
                        data-testid={`obj-agg-stage-remove-${idx}`}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <textarea
                    className="obj-textarea"
                    style={{ minHeight: 62 }}
                    value={stage.expressionJson}
                    onChange={(e) => handleUpdateStage(idx, { expressionJson: e.target.value })}
                    placeholder='{ "status": "completed" }'
                    data-testid={`obj-agg-stage-expr-${idx}`}
                  />
                </div>
              ))}
            </div>

            <div className="obj-actions-row">
              <button
                type="button"
                className="obj-btn obj-btn-primary"
                disabled={isBusy || !aggCollection.trim()}
                onClick={() => handleRunAggregation()}
                data-testid="obj-agg-run-btn"
              >
                <Play size={12} /> Run Full Pipeline
              </button>
            </div>

            <div className="obj-field">
              <label>Aggregation Result (JSON)</label>
              <pre className="obj-pre-box" data-testid="obj-agg-result">
                {aggResult
                  ? JSON.stringify(aggResult.rows, null, 2)
                  : '// Run or preview a stage to inspect documents'}
              </pre>
            </div>
          </div>
        )}

        {activeTab !== 'aggregation' && (
          <div className="obj-field">
            <label>DDL Preview</label>
            <pre className="obj-pre-box" data-testid="obj-ddl-preview">
              {ddlPreview || '-- Click "Generate DDL" to preview SQL'}
            </pre>
          </div>
        )}

        {statusBanner && (
          <div
            className={`obj-result-banner ${statusBanner.type}`}
            data-testid="obj-status-banner"
          >
            {statusBanner.message}
          </div>
        )}
    </DialogShell>
    {confirmReplace && (
      <ConfirmDialog
        title="Replace object"
        confirmLabel="Replace"
        onConfirm={() => {
          setConfirmReplace(null);
          confirmReplace.apply();
        }}
        onCancel={() => setConfirmReplace(null)}
      >
        {confirmReplace.text}
      </ConfirmDialog>
    )}
    {confirmDropView && (
      <ConfirmDialog title="Drop View" confirmLabel="Drop View" onCancel={() => setConfirmDropView(false)} onConfirm={() => void handleDropView()}>
        Drop the view <strong>{dialect === 'postgres' ? qualify(viewName) : `${database ? `${database}.` : ''}${viewName.trim()}`}</strong> on{' '}
        <strong>{sessionLabel(sessionId || '')}</strong>? This cannot be undone.
      </ConfirmDialog>
    )}
    </>
  );
};
