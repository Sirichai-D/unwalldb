/** ER Model: Add Existing Table lists only the tables not in the diagram yet */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

const node = (tableName: string) => ({
  tableName,
  x: 0,
  y: 0,
  width: 210,
  height: 80,
  columns: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, isForeignKey: false, nullable: false }],
});
let inDb: string[];
beforeEach(() => {
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects: async () => inDb.map((name) => ({ name, kind: 'table' })) },
    phase6: {
      ...api.phase6,
      // the diagram opens with the first two tables
      buildERDiagram: async () => ({ success: true, database: 'main', dialect: 'postgres', nodes: inDb.slice(0, 2).map(node), edges: [], ddlScript: '', executionTimeMs: 1 }),
    },
  };
});

const open = async () => {
  render(<SyncAndModelingModal isOpen sessionId="s" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />);
  await waitFor(() => expect(document.querySelectorAll('.p6-er-node')).toHaveLength(2));
};
const pickerTables = () => [...document.querySelectorAll('.p6-checkbox-row')].map((el) => el.textContent?.trim());

describe('Add Existing Table', () => {
  it('lists only the tables not in the diagram', async () => {
    inDb = ['a', 'b', 'c', 'd'];
    await open();
    await act(async () => void fireEvent.click(screen.getByTestId('btn-er-add-table')));
    expect(pickerTables()).toEqual(['c', 'd']);
  });

  it('says so, with no list, when every table is already in the diagram', async () => {
    inDb = ['a', 'b'];
    await open();
    await act(async () => void fireEvent.click(screen.getByTestId('btn-er-add-table')));
    expect(pickerTables()).toEqual([]);
    expect(screen.getByTestId('p6-sync-status-banner')).toHaveTextContent('already in the diagram');
  });
});
