import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TabItem } from '../../src/renderer/components/workspace/TabItem';

describe('Objects tab', () => {
  afterEach(() => {
    document.head.innerHTML = '';
  });

  // jsdom does no layout: this only checks that the rule is there
  it('grows to fill the workspace row', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve('src/renderer/components/shell/ObjectBrowser.css'), 'utf8');
    document.head.appendChild(style);
    const el = document.body.appendChild(document.createElement('div'));
    el.className = 'object-browser';
    expect(getComputedStyle(el).flexGrow).toBe('1');
    expect(getComputedStyle(el).minWidth).toMatch(/^0(px)?$/);
    el.remove();
  });

  it('has its own tab icon, not the query terminal', () => {
    render(
      <TabItem
        tab={{ id: 'b', title: 'Objects: main', type: 'browser', environment: 'dev', isDirty: false }}
        isActive
        onSelect={() => {}}
        onClose={() => {}}
      />
    );
    const icon = screen.getByTestId('tab-item-b').querySelector('.tab-type-icon')!;
    expect(icon.getAttribute('class')).not.toMatch(/terminal/);
  });
});
