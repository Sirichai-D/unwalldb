import React, { useEffect, useRef, useState } from 'react';
import type { ExplainPlanNode, QueryExplainResponse } from '@shared/types/query';
import './explain-plan-tree.css';

interface Target {
  sessionId?: string;
  editorId?: string;
  database?: string;
}

/**
 * "Measure actual time": explains the shown statement again with `analyze`, against the connection the
 * plan came from. A new plan drops the measurement, and a late answer with it.
 */
export function useMeasuredPlan(explainPlan: QueryExplainResponse | null | undefined, target: Target) {
  const origin = useRef<{ plan: typeof explainPlan; target: Target }>({ plan: explainPlan, target });
  if (origin.current.plan !== explainPlan) origin.current = { plan: explainPlan, target };
  const running = useRef<string | null>(null);
  const [state, setState] = useState<{
    of?: QueryExplainResponse | null;
    plan?: QueryExplainResponse;
    busy?: boolean;
    error?: string;
  }>({});
  const current = state.of === explainPlan ? state : {};

  const stop = () => {
    if (running.current) void window.unwalldbApi?.query?.cancel(running.current);
  };
  useEffect(
    () => () => {
      stop();
      running.current = null;
    },
    [explainPlan]
  );

  const measure = async () => {
    const { sessionId, editorId, database } = origin.current.target;
    if (!explainPlan || !sessionId) return;
    const queryId = crypto.randomUUID();
    running.current = queryId;
    setState({ of: explainPlan, plan: current.plan, busy: true });
    let next: { plan?: QueryExplainResponse; error?: string };
    try {
      const res = await window.unwalldbApi.query.explain({
        sessionId,
        editorId,
        database,
        sql: explainPlan.sql,
        analyze: true,
        queryId,
      });
      // a measured plan has no conditions to read: the estimate's hints still stand
      const hints = [...new Set([...(res.hints ?? []), ...(explainPlan.hints ?? [])])].slice(0, 3);
      next = res.success
        ? { plan: { ...res, hints } }
        : { plan: current.plan, error: res.cancelled ? undefined : res.error };
    } catch (err: any) {
      next = { plan: current.plan, error: err?.message || String(err) };
    }
    if (running.current !== queryId) return;
    running.current = null;
    setState({ of: explainPlan, ...next });
  };

  const shown = current.plan ?? explainPlan;
  const control =
    explainPlan?.measurable && origin.current.target.sessionId ? (
      <div className="query-message-card explain-measure" data-testid="explain-measure">
        {current.busy ? (
          <button type="button" data-testid="explain-measure-stop" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="button" data-testid="explain-measure-btn" onClick={() => void measure()}>
            Measure actual time
          </button>
        )}
        <span className="explain-measure-note">
          Runs the statement on a separate read-only connection: does not see this tab's uncommitted changes, temp
          tables or session settings
        </span>
        {current.error && (
          <div className="query-error-banner" data-testid="explain-measure-error">
            {current.error}
          </div>
        )}
      </div>
    ) : null;

  return { shown, control };
}

/** The plan's nodes, indented under their parents, collapsible, with each one's share of the cost */
export const ExplainPlanTree: React.FC<{ nodes: ExplainPlanNode[] }> = ({ nodes }) => {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  useEffect(() => setCollapsed(new Set()), [nodes]);

  const indexById = new Map<unknown, number>();
  const depth: number[] = [];
  const hidden: boolean[] = [];
  const hasChildren: boolean[] = [];
  nodes.forEach((node, idx) => {
    const parent = node.parentId === undefined ? undefined : indexById.get(node.parentId);
    indexById.set(node.id, idx);
    depth[idx] = parent === undefined ? 0 : depth[parent] + 1;
    hidden[idx] = parent !== undefined && (hidden[parent] || collapsed.has(parent));
    if (parent !== undefined) hasChildren[parent] = true;
  });
  const heaviest = Math.max(0, ...nodes.map((node) => node.costShare ?? 0));
  const hasShares = heaviest > 0;
  const measured = nodes.some((node) => node.actualRows !== undefined || node.loops !== undefined);

  const toggle = (idx: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(idx)) next.add(idx);
      return next;
    });

  return (
    <div className="query-message-card explain-tree">
      <table data-testid="explain-nodes-table">
        <thead>
          <tr>
            <th>Operation</th>
            <th>Target</th>
            <th>Scan</th>
            <th>{measured ? 'Est. rows' : 'Rows'}</th>
            {measured && <th>Actual rows</th>}
            {measured && <th>Loops</th>}
            {measured && <th>Time (ms)</th>}
            <th>Cost</th>
            {hasShares && <th>Share of cost</th>}
            <th>Extra</th>
          </tr>
        </thead>
        <tbody>
          {nodes.map((node, idx) => {
            if (hidden[idx]) return null;
            const isHeaviest = hasShares && node.costShare === heaviest;
            const percent = Math.round((node.costShare ?? 0) * 100);
            return (
              <tr
                key={idx}
                data-testid={`explain-node-${idx}`}
                data-depth={depth[idx]}
                className={
                  [node.isFullScan && 'explain-full-scan-row', isHeaviest && 'explain-heaviest-row']
                    .filter(Boolean)
                    .join(' ') || undefined
                }
              >
                <td className="explain-operation" style={{ paddingLeft: 10 + depth[idx] * 18 }}>
                  {hasChildren[idx] ? (
                    <button
                      type="button"
                      className="explain-toggle"
                      data-testid={`explain-toggle-${idx}`}
                      aria-expanded={!collapsed.has(idx)}
                      aria-label={collapsed.has(idx) ? 'Expand' : 'Collapse'}
                      onClick={() => toggle(idx)}
                    >
                      {collapsed.has(idx) ? '▸' : '▾'}
                    </button>
                  ) : (
                    <span className="explain-toggle" />
                  )}
                  {node.operation}
                </td>
                <td>{node.target ?? '-'}</td>
                <td>
                  {node.isFullScan ? (
                    <span className="explain-full-scan-badge" data-testid={`explain-full-scan-badge-${idx}`}>
                      FULL SCAN
                    </span>
                  ) : (
                    'Index / Direct'
                  )}
                </td>
                <td>{node.rows ?? '-'}</td>
                {measured && <td>{node.actualRows ?? '-'}</td>}
                {measured && <td>{node.loops === 0 ? 'never run' : (node.loops ?? '-')}</td>}
                {measured && <td>{node.actualTimeMs ?? '-'}</td>}
                <td>{node.cost ?? '-'}</td>
                {hasShares && (
                  <td className="explain-share" data-testid={`explain-share-${idx}`}>
                    <span className="explain-bar">
                      <span style={{ width: `${percent}%` }} />
                    </span>
                    {percent}%
                  </td>
                )}
                <td className="explain-extra">{node.extra ?? '-'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
