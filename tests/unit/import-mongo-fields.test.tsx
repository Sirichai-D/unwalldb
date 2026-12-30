import { describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { ImportWizardModal } from '../../src/renderer/components/wizards';

describe('Import wizard: the columns of a MongoDB collection', () => {
  it('takes them from the newest documents, not from the schema that only knows _id', async () => {
    const getTableSchema = vi.fn();
    const queryTableData = vi.fn(async () => ({
      rows: [],
      columns: [
        { name: '_id', type: 'OBJECTID', nullable: false, isPrimaryKey: true },
        { name: 'price', type: 'DOUBLE', nullable: true, isPrimaryKey: false },
      ],
    }));
    (window as any).unwalldbApi = {
      ...(window as any).unwalldbApi,
      designer: { getTableSchema },
      table: { listObjects: vi.fn(async () => [{ name: 'items', kind: 'table' }]), queryTableData },
    };

    await act(async () => {
      render(
        <ImportWizardModal isOpen sessionId="s1" database="shop" dialect="mongodb" initialTable="items" onClose={vi.fn()} />
      );
    });

    expect(queryTableData).toHaveBeenCalledWith(
      expect.objectContaining({ table: 'items', limit: 50, orderBy: [{ column: '_id', direction: 'DESC' }] })
    );
    expect(getTableSchema).not.toHaveBeenCalled();
    expect(screen.getByTestId('imp-wiz-map-source-1')).toBeInTheDocument();
    expect(screen.getByText('price')).toBeInTheDocument();
  });
});
