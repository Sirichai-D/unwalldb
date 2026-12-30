import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ServerObjectsModal } from '../../src/renderer/components/objects';
import type { AggregationStage, ServerObjectsApi } from '../../src/shared/types/server-objects';

function createMockObjectsApi(): ServerObjectsApi {
  return {
    generateViewDDL: vi.fn(async (_dialect, def) => ({
      success: true,
      sql: `CREATE${def.orReplace ? ' OR REPLACE' : ''} VIEW \`${def.name}\` AS ${def.selectSql};`,
    })),
    applyView: vi.fn(async (_sessionId, def) => ({
      success: true,
      sqlExecuted: `CREATE OR REPLACE VIEW \`${def.name}\` AS ${def.selectSql};`,
      executionTimeMs: 12,
    })),
    dropObject: vi.fn(async (_sessionId, objectType, name) => ({
      success: true,
      sqlExecuted: `DROP ${objectType.toUpperCase()} IF EXISTS \`${name}\`;`,
      executionTimeMs: 5,
    })),
    generateRoutineDDL: vi.fn(async (_dialect, def) => ({
      success: true,
      sql: `CREATE ${def.kind.toUpperCase()} \`${def.name}\`() BEGIN ${def.bodySql} END;`,
    })),
    applyRoutine: vi.fn(async (_sessionId, def) => ({
      success: true,
      sqlExecuted: `CREATE ${def.kind.toUpperCase()} \`${def.name}\`() BEGIN ${def.bodySql} END;`,
      executionTimeMs: 18,
    })),
    executeRoutine: vi.fn(async (opts) => ({
      success: true,
      sqlExecuted: `CALL \`${opts.name}\`(${opts.args.map((a: any) => JSON.stringify(a)).join(', ')});`,
      rows: [{ result: 42, label: 'ok' }],
      executionTimeMs: 9,
    })),
    generateTriggerDDL: vi.fn(async (_dialect, def) => ({
      success: true,
      sql: `CREATE TRIGGER \`${def.name}\` ${def.timing} ${def.event} ON \`${def.tableName}\` FOR EACH ROW BEGIN ${def.bodySql} END;`,
    })),
    applyTrigger: vi.fn(async (_sessionId, def) => ({
      success: true,
      sqlExecuted: `CREATE TRIGGER \`${def.name}\` ${def.timing} ${def.event} ON \`${def.tableName}\`;`,
      executionTimeMs: 11,
    })),
    generateEventDDL: vi.fn(async (_dialect, def) => ({
      success: true,
      sql: `CREATE EVENT \`${def.name}\` ON SCHEDULE ${def.scheduleType} ${def.scheduleValue} DO ${def.bodySql}`,
    })),
    applyEvent: vi.fn(async (_sessionId, def) => ({
      success: true,
      sqlExecuted: `CREATE EVENT \`${def.name}\` ON SCHEDULE ${def.scheduleType} ${def.scheduleValue};`,
      executionTimeMs: 14,
    })),
    getObjectDefinitions: vi.fn(async () => ({ success: true, definitions: [] })),
    saveObjectDefinition: vi.fn(async () => ({ success: true, sqlExecuted: '', executionTimeMs: 1 })),
    runAggregation: vi.fn(async (opts) => ({
      success: true,
      pipeline: opts.stages
        .filter((s: AggregationStage) => s.enabled !== false)
        .slice(0, typeof opts.upToStageIndex === 'number' ? opts.upToStageIndex + 1 : undefined)
        .map((s: AggregationStage) => ({ [s.operator]: JSON.parse(s.expressionJson || '{}') })),
      rows:
        typeof opts.upToStageIndex === 'number'
          ? [{ _id: 'preview-1', stage: opts.upToStageIndex + 1 }]
          : [{ _id: 'final-1', total: 150 }],
      stageCount:
        typeof opts.upToStageIndex === 'number'
          ? opts.upToStageIndex + 1
          : opts.stages.filter((s: AggregationStage) => s.enabled !== false).length,
      executionTimeMs: 22,
    })),
  };
}

describe('Unit: ServerObjectsModal (Module 13)', () => {
  let mockObjectsApi: ServerObjectsApi;

  beforeEach(() => {
    vi.clearAllMocks();
    mockObjectsApi = createMockObjectsApi();
    (window as any).unwalldbApi = {
      ...(window as any).unwalldbApi,
      objects: mockObjectsApi,
    };
  });

  it('renders nothing when closed and renders 5 tabs when open', () => {
    const { rerender } = render(
      <ServerObjectsModal isOpen={false} sessionId="sess-1" onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('server-objects-modal')).not.toBeInTheDocument();

    rerender(<ServerObjectsModal isOpen={true} sessionId="sess-1" database="app_db" dialect="mysql" onClose={vi.fn()} />);
    expect(screen.getByTestId('server-objects-modal')).toBeInTheDocument();
    expect(screen.getByTestId('obj-tab-views')).toBeInTheDocument();
    expect(screen.getByTestId('obj-tab-routines')).toBeInTheDocument();
    expect(screen.getByTestId('obj-tab-triggers')).toBeInTheDocument();
    expect(screen.getByTestId('obj-tab-events')).toBeInTheDocument();
    expect(screen.getByTestId('obj-tab-aggregation')).toBeInTheDocument();
  });

  it('Views tab: generates DDL preview, applies view, and drops view', async () => {
    render(
      <ServerObjectsModal isOpen={true} sessionId="sess-1" database="app_db" dialect="mysql" onClose={vi.fn()} />
    );

    fireEvent.change(screen.getByTestId('obj-view-name-input'), { target: { value: 'v_active_users' } });
    fireEvent.change(screen.getByTestId('obj-view-check-select'), { target: { value: 'CASCADED' } });
    fireEvent.change(screen.getByTestId('obj-view-sql-input'), {
      target: { value: 'SELECT id, email FROM users WHERE active = 1' },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-view-preview-btn'));
    });

    expect(mockObjectsApi.generateViewDDL).toHaveBeenCalledWith('mysql', {
      name: 'v_active_users',
      database: 'app_db',
      selectSql: 'SELECT id, email FROM users WHERE active = 1',
      orReplace: true,
      checkOption: 'CASCADED',
    });
    expect(screen.getByTestId('obj-ddl-preview')).toHaveTextContent('v_active_users');

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-view-apply-btn'));
    });
    expect(mockObjectsApi.applyView).toHaveBeenCalledWith('sess-1', expect.objectContaining({ name: 'v_active_users' }));
    expect(screen.getByTestId('obj-status-banner')).toHaveTextContent('View applied successfully');

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-view-drop-btn'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-dialog-ok'));
    });
    expect(mockObjectsApi.dropObject).toHaveBeenCalledWith('sess-1', 'view', 'v_active_users', 'app_db');
    expect(screen.getByTestId('obj-status-banner')).toHaveTextContent('dropped');
  });

  it('Routines tab: builds parameters, generates DDL, applies, and executes routine with args', async () => {
    render(
      <ServerObjectsModal isOpen={true} sessionId="sess-1" database="app_db" dialect="mysql" onClose={vi.fn()} />
    );

    fireEvent.click(screen.getByTestId('obj-tab-routines'));
    fireEvent.change(screen.getByTestId('obj-routine-kind-select'), { target: { value: 'function' } });
    fireEvent.change(screen.getByTestId('obj-routine-name-input'), { target: { value: 'fn_add' } });
    fireEvent.change(screen.getByTestId('obj-routine-return-input'), { target: { value: 'INT' } });
    fireEvent.click(screen.getByTestId('obj-routine-deterministic-checkbox'));

    // Add 2 parameters, then remove the 2nd
    fireEvent.click(screen.getByTestId('obj-routine-add-param-btn'));
    fireEvent.click(screen.getByTestId('obj-routine-add-param-btn'));
    fireEvent.change(screen.getByTestId('obj-routine-param-mode-0'), { target: { value: 'IN' } });
    fireEvent.change(screen.getByTestId('obj-routine-param-name-0'), { target: { value: 'a' } });
    fireEvent.change(screen.getByTestId('obj-routine-param-type-0'), { target: { value: 'INT' } });
    fireEvent.click(screen.getByTestId('obj-routine-remove-param-1'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-routine-preview-btn'));
    });
    expect(mockObjectsApi.generateRoutineDDL).toHaveBeenCalledWith(
      'mysql',
      expect.objectContaining({
        kind: 'function',
        name: 'fn_add',
        returnType: 'INT',
        deterministic: true,
        parameters: [{ mode: 'IN', name: 'a', type: 'INT' }],
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-routine-apply-btn'));
    });
    expect(mockObjectsApi.applyRoutine).toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('obj-routine-args-input'), { target: { value: '10, "hello"' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-routine-execute-btn'));
    });

    expect(mockObjectsApi.executeRoutine).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      database: 'app_db',
      kind: 'function',
      name: 'fn_add',
      args: [10, 'hello'],
    });
    expect(screen.getByTestId('obj-routine-exec-result')).toHaveTextContent('42');
    expect(screen.getByTestId('obj-routine-exec-result')).toHaveTextContent('ok');
  });

  it('Triggers tab: generates DDL and applies trigger', async () => {
    render(
      <ServerObjectsModal isOpen={true} sessionId="sess-1" database="app_db" dialect="postgres" onClose={vi.fn()} />
    );

    fireEvent.click(screen.getByTestId('obj-tab-triggers'));
    fireEvent.change(screen.getByTestId('obj-trigger-name-input'), { target: { value: 'trg_audit' } });
    fireEvent.change(screen.getByTestId('obj-trigger-table-input'), { target: { value: 'orders' } });
    fireEvent.change(screen.getByTestId('obj-trigger-timing-select'), { target: { value: 'AFTER' } });
    fireEvent.change(screen.getByTestId('obj-trigger-event-select'), { target: { value: 'UPDATE' } });

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-trigger-preview-btn'));
    });
    expect(mockObjectsApi.generateTriggerDDL).toHaveBeenCalledWith(
      'postgres',
      expect.objectContaining({
        name: 'trg_audit',
        tableName: 'orders',
        timing: 'AFTER',
        event: 'UPDATE',
      })
    );
    expect(screen.getByTestId('obj-ddl-preview')).toHaveTextContent('trg_audit');

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-trigger-apply-btn'));
    });
    expect(mockObjectsApi.applyTrigger).toHaveBeenCalled();
    expect(screen.getByTestId('obj-status-banner')).toHaveTextContent('Trigger applied successfully');
  });

  it('Events tab: generates DDL and applies scheduled event', async () => {
    render(
      <ServerObjectsModal isOpen={true} sessionId="sess-1" database="app_db" dialect="mysql" onClose={vi.fn()} />
    );

    fireEvent.click(screen.getByTestId('obj-tab-events'));
    fireEvent.change(screen.getByTestId('obj-event-name-input'), { target: { value: 'ev_purge' } });
    fireEvent.change(screen.getByTestId('obj-event-schedule-type-select'), { target: { value: 'EVERY' } });
    fireEvent.change(screen.getByTestId('obj-event-schedule-value-input'), { target: { value: '1 HOUR' } });
    fireEvent.change(screen.getByTestId('obj-event-status-select'), { target: { value: 'ENABLE' } });

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-event-preview-btn'));
    });
    expect(mockObjectsApi.generateEventDDL).toHaveBeenCalledWith(
      'mysql',
      expect.objectContaining({
        name: 'ev_purge',
        scheduleType: 'EVERY',
        scheduleValue: '1 HOUR',
        status: 'ENABLE',
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-event-apply-btn'));
    });
    expect(mockObjectsApi.applyEvent).toHaveBeenCalled();
    expect(screen.getByTestId('obj-status-banner')).toHaveTextContent('Event applied successfully');
  });

  it('MongoDB Aggregation tab: adds $match, $group, $lookup stages, previews stage, and runs full pipeline', async () => {
    render(
      <ServerObjectsModal isOpen={true} sessionId="sess-mongo" database="shop" dialect="mongodb" onClose={vi.fn()} />
    );

    // Defaults to aggregation tab for mongodb dialect
    expect(screen.getByTestId('obj-panel-aggregation')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('obj-agg-collection-input'), { target: { value: 'orders' } });

    // Stage 0: $match
    fireEvent.change(screen.getByTestId('obj-agg-stage-expr-0'), {
      target: { value: '{"status": "paid"}' },
    });

    // Add Stage 1: $group
    fireEvent.click(screen.getByTestId('obj-agg-add-stage-btn'));
    fireEvent.change(screen.getByTestId('obj-agg-stage-op-1'), { target: { value: '$group' } });
    fireEvent.change(screen.getByTestId('obj-agg-stage-expr-1'), {
      target: { value: '{"_id": "$customerId", "total": {"$sum": "$amount"}}' },
    });

    // Add Stage 2: $lookup
    fireEvent.click(screen.getByTestId('obj-agg-add-stage-btn'));
    fireEvent.change(screen.getByTestId('obj-agg-stage-op-2'), { target: { value: '$lookup' } });
    fireEvent.change(screen.getByTestId('obj-agg-stage-expr-2'), {
      target: { value: '{"from": "customers", "localField": "_id", "foreignField": "_id", "as": "customer"}' },
    });

    // Preview up to Stage 2 (index 1)
    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-agg-preview-stage-1'));
    });
    expect(mockObjectsApi.runAggregation).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-mongo',
        database: 'shop',
        collection: 'orders',
        upToStageIndex: 1,
      })
    );
    expect(screen.getByTestId('obj-agg-result')).toHaveTextContent('preview-1');

    // Run Full Pipeline
    await act(async () => {
      fireEvent.click(screen.getByTestId('obj-agg-run-btn'));
    });
    expect(mockObjectsApi.runAggregation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'sess-mongo',
        collection: 'orders',
      })
    );
    expect(screen.getByTestId('obj-agg-result')).toHaveTextContent('final-1');
    expect(screen.getByTestId('obj-status-banner')).toHaveTextContent('Pipeline executed');
  });
});
