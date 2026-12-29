/** Drives the CodeMirror SQL editor in jsdom, where fireEvent.change does nothing. */
import { act, fireEvent } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { EditorView } from '@codemirror/view';

/** The editor inside `root`; the whole page when only one is mounted */
export function sqlEditor(root: ParentNode = document): EditorView {
  const dom = root.querySelector<HTMLElement>('.cm-editor');
  const view = dom && EditorView.findFromDOM(dom);
  if (!view) throw new Error('no SQL editor here');
  return view;
}

export const getValue = (root?: ParentNode) => sqlEditor(root).state.doc.toString();

/** The user replaces the whole text and ends with the caret after it */
export function type(text: string, root?: ParentNode) {
  const view = sqlEditor(root);
  act(() => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
      userEvent: 'input.type',
    });
  });
}

/** Same edit, for text the test only needs to be there */
export const setValue = type;

export function select(from: number, to = from, root?: ParentNode) {
  const view = sqlEditor(root);
  act(() => {
    view.dispatch({ selection: { anchor: from, head: to } });
  });
}

/** False when the key was handled (default prevented), like fireEvent.keyDown */
export const press = (init: KeyboardEventInit & { keyCode?: number }, root?: ParentNode) =>
  fireEvent.keyDown(sqlEditor(root).contentDOM, init);

const items = (root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>('.cm-tooltip-autocomplete li')];

/** The open suggestion list: what each row offers; empty when there is no list */
export const suggestions = (root?: ParentNode) =>
  items(root).map((li) => li.querySelector('.cm-completionLabel')!.textContent);

export const suggestionRow = (index: number, root?: ParentNode) => items(root)[index];

export const selectedSuggestion = (root: ParentNode = document) =>
  root.querySelector('.cm-tooltip-autocomplete li[aria-selected] .cm-completionLabel')?.textContent;

/** The user types at the caret, so the list and snippet fields behave as for real keys */
export function insert(text: string, root?: ParentNode) {
  const view = sqlEditor(root);
  act(() => {
    view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' });
  });
}

/** Long enough for a list that was going to open to have opened */
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 250)));

/** Waits for the list, which CodeMirror opens a moment after the key */
export async function openList(root?: ParentNode) {
  // a list left from the last key is still up until the new one is ready
  await settle();
  await act(async () => {
    await vi.waitFor(() => expect(suggestions(root).length).toBeGreaterThan(0));
  });
  return suggestions(root);
}
