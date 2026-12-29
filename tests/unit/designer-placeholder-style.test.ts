import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

// jsdom does not compute ::placeholder, so the rule itself is checked
describe('Table Designer column grid placeholders', () => {
  it('are invisible until the cell is focused', () => {
    const css = readFileSync(resolve('src/renderer/components/designer/designer.css'), 'utf8');
    const rule = css.match(/([^{}]*):not\(:focus\)::placeholder\s*\{([^}]*)\}/);
    expect(rule?.[2]).toMatch(/color:\s*transparent/);
    for (const hint of ['len', 'dec', 'default', 'comment']) {
      expect(rule?.[1]).toContain(`[placeholder='${hint}']`);
    }
    expect(rule?.[1]).not.toContain('column_name');
  });
});
