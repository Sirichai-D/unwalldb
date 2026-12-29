import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { InspectorDrawer } from '../../src/renderer/components/grid/InspectorDrawer';

const stats = (value: unknown) => {
  cleanup();
  const column = { name: 'payload', type: 'BLOB', nullable: true } as any;
  render(<InspectorDrawer isOpen onClose={() => {}} selectedCell={{ rowIndex: 0, column, value }} />);
  return screen.getByTestId('inspector-text-stats').textContent;
};

describe('Row Details size', () => {
  it('counts the bytes of a binary value, not its hex characters', () => {
    expect(stats(new Uint8Array([171, 255]))).toContain('2 bytes');
    expect(stats({ type: 'Buffer', data: [0, 1, 2] })).toContain('3 bytes');
    expect(stats(new Uint8Array(1024))).toContain('1.00 KB');
    // text is still measured as UTF-8
    expect(stats('é')).toContain('2 bytes');
  });
});
