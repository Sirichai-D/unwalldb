import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DataCell } from '../../src/renderer/components/grid/DataCell';

// A SQLite column typed INTEGER holds 64-bit values
const column = { name: 'n', type: 'INTEGER', nullable: true, isPrimaryKey: false } as any;

const commit = (value: unknown, typed: string) => {
  const onCommit = vi.fn();
  render(<DataCell rowIndex={0} column={column} value={value} isEditing onCommit={onCommit} />);
  const input = screen.getByTestId('cell-editor-input');
  fireEvent.change(input, { target: { value: typed } });
  fireEvent.keyDown(input, { key: 'Enter' });
  return onCommit.mock.calls[0][0];
};

describe('editing 64-bit values in an INTEGER column', () => {
  afterEach(cleanup);

  it('keeps every digit', () => {
    expect(commit('9007199254740993', '9007199254740995')).toBe('9007199254740995');
    cleanup();
    // Number() prints this one back unchanged although it holds 18014398509481992
    expect(commit(5, '18014398509481990')).toBe('18014398509481990');
  });

  it('still commits small integers as numbers', () => {
    expect(commit(5, '6')).toBe(6);
  });
});
