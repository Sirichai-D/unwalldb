/**
 * Middle-click and the right-click menu close workspace tabs through requestClose*, so unsaved work
 * gets the save dialog and never window.confirm.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { WorkspaceProvider, useWorkspace } from '@/contexts/WorkspaceContext';
import { MultiTabBar } from '@/components/workspace/MultiTabBar';

let workspace: ReturnType<typeof useWorkspace>;
const Probe = () => {
  workspace = useWorkspace();
  return null;
};

const originalConfirm = window.confirm;
let confirmCalls = 0;

const openTabs = (ids: string[], dirty: string[] = []) => {
  render(
    <WorkspaceProvider>
      <Probe />
      <MultiTabBar />
    </WorkspaceProvider>
  );
  act(() => {
    workspace.closeAllTabs(true);
    ids.forEach((id) => workspace.openTab({ id, title: id, type: 'query', environment: 'dev' }));
  });
  act(() => dirty.forEach((id) => workspace.setTabDirty(id, true)));
  expect(tabIds()).toEqual(ids);
};

const tabIds = () => workspace.tabs.map((t) => t.id);
const auxClick = async (id: string, button: number) => {
  const event = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button });
  await act(async () => void fireEvent(screen.getByTestId(`tab-item-${id}`), event));
};
const rightClick = (id: string) => fireEvent.contextMenu(screen.getByTestId(`tab-item-${id}`));
const item = (name: string) => screen.getByRole('menuitem', { name });
const choose = (name: string) => act(async () => void fireEvent.click(item(name)));
const expectSaveDialog = () => {
  expect(screen.getByTestId('unsaved-changes-dialog')).toBeInTheDocument();
  expect(confirmCalls).toBe(0);
};

describe('Closing workspace tabs with the mouse', () => {
  beforeEach(() => {
    confirmCalls = 0;
    // a plain function: requestCloseTab skips its dialog when confirm is a vi mock
    window.confirm = () => {
      confirmCalls++;
      return true;
    };
  });
  afterEach(() => {
    window.confirm = originalConfirm;
  });

  it('middle-click closes a clean tab, and other buttons do not', async () => {
    openTabs(['a', 'b']);
    await auxClick('a', 2);
    expect(tabIds()).toEqual(['a', 'b']);
    // preventDefault on the press keeps the browser from starting autoscroll
    expect(fireEvent.mouseDown(screen.getByTestId('tab-item-a'), { button: 1 })).toBe(false);
    await auxClick('a', 1);
    expect(tabIds()).toEqual(['b']);
  });

  it('middle-click on a dirty tab asks to save instead of closing', async () => {
    openTabs(['a', 'b'], ['a']);
    await auxClick('a', 1);
    expectSaveDialog();
    expect(tabIds()).toEqual(['a', 'b']);
  });

  it('Close closes the right-clicked tab, which the right-click did not activate', async () => {
    openTabs(['a', 'b', 'c']);
    rightClick('a');
    expect(workspace.activeTabId).toBe('c');
    await choose('Close');
    expect(tabIds()).toEqual(['b', 'c']);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Close on a dirty tab asks to save', async () => {
    openTabs(['a', 'b'], ['a']);
    rightClick('a');
    await choose('Close');
    expectSaveDialog();
    expect(tabIds()).toEqual(['a', 'b']);
  });

  it('Close Others keeps only the right-clicked tab', async () => {
    openTabs(['a', 'b', 'c']);
    rightClick('a');
    await choose('Close Others');
    expect(tabIds()).toEqual(['a']);
  });

  it('Close Others asks to save when another tab is dirty', async () => {
    openTabs(['a', 'b', 'c'], ['b']);
    rightClick('a');
    await choose('Close Others');
    expectSaveDialog();
    expect(tabIds()).toEqual(['a', 'b', 'c']);
  });

  it('Close All closes every tab', async () => {
    openTabs(['a', 'b']);
    rightClick('a');
    await choose('Close All');
    expect(tabIds()).toEqual([]);
  });

  it('Close All asks to save when a tab is dirty', async () => {
    openTabs(['a', 'b'], ['b']);
    rightClick('a');
    await choose('Close All');
    expectSaveDialog();
    expect(tabIds()).toEqual(['a', 'b']);
  });

  it('Close Others is disabled with one tab', () => {
    openTabs(['a']);
    rightClick('a');
    expect(item('Close Others')).toBeDisabled();
    expect(item('Close')).toBeEnabled();
  });

  it('Esc and a click outside close the menu', () => {
    openTabs(['a', 'b']);
    rightClick('a');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();

    rightClick('a');
    fireEvent.mouseDown(item('Close'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(tabIds()).toEqual(['a', 'b']);
  });
});
