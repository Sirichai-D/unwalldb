import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { Annotation, Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, placeholder as placeholderText } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentLess, isolateHistory } from '@codemirror/commands';
import { HighlightStyle, ensureSyntaxTree, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionStatus,
  currentCompletions,
  moveCompletionSelection,
  pickedCompletion,
  snippet,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { search, searchKeymap } from '@codemirror/search';
import { sql as sqlLanguage, MySQL, PostgreSQL, SQLite, StandardSQL, SQLDialect } from '@codemirror/lang-sql';
import { tags } from '@lezer/highlight';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type { SqlSuggestionItem } from './sql-autocomplete';

export interface SqlCodeEditorHandle {
  focus(): void;
  getSelection(): { from: number; to: number };
  setSelection(from: number, to: number): void;
  /** Another file's text: undo must not bring the old one back */
  resetDoc(text: string): void;
  openCompletion(): void;
  closeCompletion(): void;
}

interface Props {
  value: string;
  /** User edits only, not changes of `value` */
  onChange(text: string, cursor: number): void;
  dialect: DatabaseDialect;
  placeholder: string;
  /** True = handled: the editor does nothing more with the key */
  onKeyDown(e: KeyboardEvent): boolean;
  /** Suggestions at `cursor` of `statement`, the one statement around the editor's cursor */
  suggest(
    statement: string,
    cursor: number,
    explicit: boolean
  ): SqlSuggestionItem[] | Promise<SqlSuggestionItem[]>;
  /** Skipped inside [inert]; the caret goes to the end */
  autoFocus?: boolean;
}

const programmatic = Annotation.define<boolean>();
const programmaticChange = () => [programmatic.of(true), isolateHistory.of('full')];
// The document holds LF only
const toLf = (text: string) => text.replace(/\r\n?/g, '\n');

const mysql = SQLDialect.define({ ...MySQL.spec, backslashEscapes: true });
const language = (dialect: DatabaseDialect) =>
  sqlLanguage({
    dialect:
      dialect === 'mysql' ? mysql : dialect === 'postgres' ? PostgreSQL : dialect === 'sqlite' ? SQLite : StandardSQL,
  });

const highlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.typeName, tags.bool, tags.null], class: 'sql-hl-keyword' },
  { tag: tags.string, class: 'sql-hl-string' },
  { tag: tags.special(tags.string), class: 'sql-hl-identifier' },
  { tag: tags.comment, class: 'sql-hl-comment' },
  { tag: tags.number, class: 'sql-hl-number' },
]);

// A longer statement is not read whole on every key; its last lines still say what comes next
const STATEMENT_LIMIT = 30_000;

/** The statement around `pos`, from the syntax tree the highlighting already keeps */
function statementAt(state: EditorState, pos: number): { from: number; text: string } {
  const tree = ensureSyntaxTree(state, pos, 50) ?? syntaxTree(state);
  let node = tree.topNode.childBefore(pos);
  while (node && node.name !== 'Statement') node = node.prevSibling;
  let from = node?.from ?? 0;
  let to = Math.max(pos, node?.to ?? pos);
  // after its semicolon, the next statement has begun
  if (!node || (node.to <= pos && state.sliceDoc(node.to - 1, node.to) === ';')) {
    let next = tree.topNode.childAfter(pos);
    while (next && next.name !== 'Statement') next = next.nextSibling;
    from = node?.to ?? 0;
    to = Math.max(pos, next?.to ?? pos);
  }
  if (to - from > STATEMENT_LIMIT) {
    from = Math.max(from, pos - 1000);
    to = pos;
  }
  return { from, text: state.sliceDoc(from, to) };
}

/** True when what is typed at `pos` is text of a string or a comment */
function inStringOrComment(state: EditorState, pos: number): boolean {
  const node = syntaxTree(state).resolveInner(pos, -1);
  // at its end, one that is closed is behind the cursor
  if (node.name === 'String') {
    const last = state.sliceDoc(pos - 1, pos);
    return pos < node.to || node.to - node.from < 2 || !/['"$]/.test(last);
  }
  if (node.name === 'BlockComment') return pos < node.to || state.sliceDoc(pos - 2, pos) !== '*/';
  return node.name === 'LineComment';
}

function toCompletion(item: SqlSuggestionItem): Completion {
  const { label, detail, kind, insertText, cursorOffset = 0 } = item;
  return {
    label,
    detail,
    type: kind,
    apply:
      kind === 'snippet'
        ? snippet(insertText)
        : (view, completion, from, to) => {
            view.dispatch({
              changes: { from, to, insert: insertText },
              selection: { anchor: from + insertText.length + cursorOffset },
              annotations: pickedCompletion.of(completion),
              userEvent: 'input.complete',
              scrollIntoView: true,
            });
          },
  };
}

const kindBadge = (completion: Completion) => {
  const badge = document.createElement('span');
  badge.className = `sql-ac-badge kind-${completion.type}`;
  badge.textContent = completion.type ?? '';
  return badge;
};

const insertSpaces = (view: EditorView) => {
  view.dispatch(view.state.replaceSelection('  '), { scrollIntoView: true, userEvent: 'input' });
  return true;
};

export const SqlCodeEditor = forwardRef<SqlCodeEditorHandle, Props>((props, ref) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const languageRef = useRef(new Compartment());
  const historyRef = useRef(new Compartment());
  // The text last given to onChange: when it comes back as `value`, there is nothing to compare
  const emittedRef = useRef<string | null>(null);
  // With nothing typed yet, Enter takes a suggestion only after the arrows have been used on the list
  const navigatedRef = useRef(false);

  useLayoutEffect(() => {
    const source = (context: CompletionContext): CompletionResult | null | Promise<CompletionResult | null> => {
      const statement = statementAt(context.state, context.pos);
      // a MongoDB command names its collection in a string
      if (propsRef.current.dialect !== 'mongodb' && inStringOrComment(context.state, context.pos)) return null;
      const cursor = context.pos - statement.from;
      const result = (items: SqlSuggestionItem[]): CompletionResult | null => {
        if (!items.length) return null;
        const token = /[A-Za-z0-9_$]*$/.exec(context.state.sliceDoc(Math.max(0, context.pos - 200), context.pos))![0];
        return {
          from: context.pos - token.length,
          options: items.map(toCompletion),
          // the order is ours, not CodeMirror's fuzzy score
          filter: false,
          // at once while typing, so the keys are not ignored until the list is asked for again
          update: (_current, _from, _to, next) => {
            const updated = source(next);
            return updated instanceof Promise ? null : updated;
          },
        };
      };
      const items = propsRef.current.suggest(statement.text, cursor, context.explicit);
      return items instanceof Promise ? items.then(result) : result(items);
    };
    const move = (forward: boolean) => (view: EditorView) => {
      if (!moveCompletionSelection(forward)(view)) return false;
      navigatedRef.current = true;
      return true;
    };
    // Enter takes the highlighted suggestion while a word is being typed, unless the word is
    // already one of them in full: then, as with no word, it is a new line unless the arrows were used
    const acceptOnEnter = (view: EditorView) => {
      if (!navigatedRef.current) {
        const pos = view.state.selection.main.head;
        const word = /[A-Za-z0-9_$]*$/.exec(view.state.sliceDoc(Math.max(0, pos - 200), pos))![0].toLowerCase();
        if (!word || currentCompletions(view.state).some((c) => c.label.toLowerCase() === word)) return false;
      }
      return acceptCompletion(view);
    };

    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: toLf(propsRef.current.value),
        extensions: [
          Prec.highest(EditorView.domEventHandlers({ keydown: (e) => propsRef.current.onKeyDown(e) })),
          // Ahead of a snippet's own Tab, which must come after an open list
          Prec.highest(
            keymap.of([
              { key: 'Tab', run: acceptCompletion },
              { key: 'Enter', run: acceptOnEnter },
              { key: 'ArrowDown', run: move(true) },
              { key: 'ArrowUp', run: move(false) },
              { key: 'Escape', run: closeCompletion },
            ])
          ),
          autocompletion({
            override: [source],
            defaultKeymap: false,
            icons: false,
            interactionDelay: 0,
            addToOptions: [{ render: kindBadge, position: 20 }],
          }),
          lineNumbers(),
          historyRef.current.of(history()),
          search(),
          keymap.of([
            { key: 'Tab', run: insertSpaces },
            { key: 'Shift-Tab', run: indentLess },
            ...searchKeymap,
            ...historyKeymap,
            // Ctrl+Shift+K opens the app's command palette, so it must not also delete the line
            ...defaultKeymap.filter((binding) => binding.key !== 'Shift-Mod-k'),
          ]),
          languageRef.current.of(language(propsRef.current.dialect)),
          syntaxHighlighting(highlightStyle),
          EditorState.tabSize.of(2),
          placeholderText(propsRef.current.placeholder),
          EditorView.contentAttributes.of({ 'aria-label': 'SQL editor' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) navigatedRef.current = false;
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(programmatic))) {
              emittedRef.current = null;
              return;
            }
            const text = update.state.doc.toString();
            emittedRef.current = text;
            propsRef.current.onChange(text, update.state.selection.main.from);
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!propsRef.current.autoFocus || !view || view.dom.closest('[inert]')) return;
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  }, []);

  // Before paint and before the next key, so an old `value` never overwrites newer typing
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || props.value === emittedRef.current) return;
    const next = toLf(props.value);
    if (next === view.state.doc.toString()) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      // where a textarea leaves the caret
      selection: { anchor: next.length },
      annotations: programmaticChange(),
    });
  }, [props.value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: languageRef.current.reconfigure(language(props.dialect)) });
  }, [props.dialect]);

  useImperativeHandle(ref, () => {
    // A caller's positions may be from before the text changed
    const clamp = (pos: number, length: number) => Math.max(0, Math.min(pos, length));
    return {
      focus: () => viewRef.current?.focus(),
      getSelection: () => {
        const range = viewRef.current?.state.selection.main;
        return { from: range?.from ?? 0, to: range?.to ?? 0 };
      },
      setSelection: (from, to) => {
        const view = viewRef.current;
        if (!view) return;
        const { length } = view.state.doc;
        view.dispatch({ selection: { anchor: clamp(from, length), head: clamp(to, length) } });
      },
      resetDoc: (text) => {
        const view = viewRef.current;
        if (!view) return;
        const insert = toLf(text);
        emittedRef.current = null;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert },
          selection: { anchor: insert.length },
          annotations: programmaticChange(),
        });
        // removing the extension drops what it remembers
        view.dispatch({ effects: historyRef.current.reconfigure([]) });
        view.dispatch({ effects: historyRef.current.reconfigure(history()) });
      },
      openCompletion: () => {
        navigatedRef.current = false;
        if (viewRef.current) startCompletion(viewRef.current);
      },
      closeCompletion: () => {
        const view = viewRef.current;
        if (view && completionStatus(view.state)) closeCompletion(view);
      },
    };
  }, []);

  return <div className="sql-editor-input" data-testid="sql-code-editor" ref={hostRef} />;
});
