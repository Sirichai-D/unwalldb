import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { InspectorDrawer } from '../../src/renderer/components/grid/InspectorDrawer';

describe('D9: column stats of a large table', () => {
  it('says the unique values were not computed', () => {
    render(
      <InspectorDrawer
        isOpen
        onClose={() => {}}
        selectedCell={{ rowIndex: 0, column: { name: 'id', type: 'INT' } as any, value: 1 }}
        columnStats={{ nullCount: 0, nullPercentage: 0 }}
        totalRows={200000}
      />
    );
    fireEvent.click(screen.getByText(/stat/i));
    expect(screen.getByText('not computed')).toBeInTheDocument();
  });
});
