import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';

describe('Stop button style', () => {
  afterEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('is red only while enabled', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve('src/renderer/components/query/query-editor.css'), 'utf8');
    document.head.appendChild(style);
    document.body.innerHTML = `
      <button class="sql-btn sql-btn-danger">on</button>
      <button class="sql-btn sql-btn-danger" disabled>off</button>
      <button class="sql-btn" disabled>plain</button>`;
    const [on, off, plain] = [...document.querySelectorAll('button')].map((b) => getComputedStyle(b));

    expect(on.backgroundColor || on.background).toMatch(/c42b1c|196, 43, 28/);
    for (const prop of ['background', 'background-color', 'border-color', 'color']) {
      expect(off.getPropertyValue(prop)).toBe(plain.getPropertyValue(prop));
    }
  });
});
