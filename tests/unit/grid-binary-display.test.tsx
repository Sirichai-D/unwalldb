import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { DataCell } from '../../src/renderer/components/grid/DataCell';

const column = { name: 'payload', type: 'VARBINARY(16)', nullable: true } as any;

const show = (value: unknown, props: Partial<React.ComponentProps<typeof DataCell>> = {}) => {
  cleanup();
  render(<DataCell rowIndex={0} column={column} value={value} {...props} />);
  return screen.getByTestId('data-cell-0-payload').textContent;
};

const bytes = [0, 1, 171, 255];

describe('binary cells', () => {
  it('shows a Uint8Array as lowercase hex', () => {
    expect(show(new Uint8Array(bytes))).toBe('0001abff');
  });

  it('shows only the bytes a view covers', () => {
    const buffer = new Uint8Array([9, 1, 171, 9]).buffer;
    expect(show(new Uint8Array(buffer, 1, 2))).toBe('01ab');
    expect(show(new DataView(buffer, 1, 2))).toBe('01ab');
  });

  it('shows a serialised Buffer object as hex', () => {
    expect(show({ type: 'Buffer', data: bytes })).toBe('0001abff');
  });

  it('highlights a search match inside the hex', () => {
    show(new Uint8Array(bytes), { searchQuery: 'AB' });
    expect(screen.getByTestId('search-highlight').textContent).toBe('ab');
  });

  it('keeps NULL and ordinary JSON values as they were', () => {
    // a binary value first, so this test depends on the change as well
    expect(show(new Uint8Array([1]))).toBe('01');
    expect(show(null)).toBe('(NULL)');
    expect(show({ a: 1 })).toBe('{"a":1}');
    expect(show({ type: 'Buffer', data: ['x'] })).toBe('{"type":"Buffer","data":["x"]}');
    expect(show({ type: 'Buffer', data: [256] })).toBe('{"type":"Buffer","data":[256]}');
  });
});
