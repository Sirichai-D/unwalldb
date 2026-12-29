/**
 * The one place that knows how each dialect quotes and comments SQL. Splitting, comment stripping and
 * the Read-Only / production classifiers in main and renderer are all built on this scanner.
 */
import type { DatabaseDialect } from '../types/connection';

export type SplitDialect = 'mysql' | 'postgres' | 'sqlite';

export interface SqlStatementSpan {
  text: string;
  /** Offset in the input where the statement starts, including leading whitespace */
  start: number;
  /** Offset just past the statement's delimiter */
  end: number;
}

export const toSplitDialect = (dialect: DatabaseDialect): SplitDialect =>
  dialect === 'mongodb' ? 'mysql' : dialect;

/**
 * c = code, q = quoted string or identifier, m = comment, x = marker of an executable comment,
 * e = code inside one
 */
type Kind = 'c' | 'q' | 'm' | 'x' | 'e';

const IDENT_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
const DOLLAR_TAG_PREFIX = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?$/y;
/** Matched against masked SQL, so a quoted DEFINER is blank */
const ROUTINE_HEADER =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*(?:CURRENT_USER(?:\s*\(\s*\))?|[\w.%$-]*(?:\s*@\s*[\w.%$-]*)?)\s*)?(?:(?:TEMP|TEMPORARY)\s+)?(?:PROCEDURE|FUNCTION|TRIGGER|EVENT)\b/i;
/** BEGIN, CASE and END [xxx] as whole words; NEW.end and @end are names */
const BLOCK_WORD =
  /(?<![.@A-Za-z0-9_$\u0080-\uffff])(BEGIN|CASE|END(?:\s+(?:IF|LOOP|WHILE|REPEAT|CASE))?)(?![A-Za-z0-9_$\u0080-\uffff])/gi;

interface ScannerOptions {
  /** Empty: never split (and no DELIMITER directives) */
  delimiter: string;
  onStatement?: (statement: SqlStatementSpan) => void;
  /** Receives every character that goes into a statement, with its kind */
  onKind?: (kinds: string) => void;
}

function createScanner(dialect: SplitDialect, options: ScannerOptions) {
  const mysql = dialect === 'mysql';
  const pg = dialect === 'postgres';
  let delimiter = options.delimiter;
  const splitting = delimiter !== '';

  let pending = '';
  let buffer = '';
  let offset = 0;
  let start = 0;
  let prev1 = '';
  let prev2 = '';
  /** Only spaces and tabs since the last newline or statement start */
  let lineBlank = true;

  let quote = '';
  let backslash = false;
  let dollarTag = '';
  let lineComment = false;
  let blockDepth = 0;
  let blockStart = 0;
  let executable = false;
  let versionDigits = false;

  /** Whether the statement creates a routine; undefined until its first delimiter */
  let routine: boolean | undefined;
  /** Open BEGIN/CASE blocks of a routine body, counted over buffer[0, counted) */
  let depth = 0;
  let counted = 0;

  const put = (text: string, kind: Kind) => {
    buffer += text;
    offset += text.length;
    options.onKind?.((executable && kind === 'c' ? 'e' : kind).repeat(text.length));
    prev2 = text.length > 1 ? text[text.length - 2] : prev1;
    prev1 = text[text.length - 1];
    if (prev1 === '\n' || prev1 === '\r') lineBlank = true;
    else if (text !== ' ' && text !== '\t') lineBlank = false;
    return text.length;
  };

  const emit = () => {
    const text = buffer.trim();
    if (text) options.onStatement?.({ text, start, end: offset });
    buffer = '';
    start = offset;
    prev1 = prev2 = '';
    lineBlank = true;
    routine = undefined;
    depth = counted = 0;
  };

  /** True when a `;` belongs to the BEGIN ... END body of a routine and so does not end it */
  const inRoutineBody = () => {
    routine ??=
      /^(?:CREATE\b|\/\*)/i.test(stripLeadingComments(buffer, dialect)) &&
      ROUTINE_HEADER.test(maskSql(buffer, dialect));
    if (!routine) return false;
    // Every earlier stop was a `;` in code, so the new text can be masked on its own
    for (const [, found] of maskSql(buffer.slice(counted), dialect).matchAll(BLOCK_WORD)) {
      const word = found.toUpperCase();
      // SQLite has no nested blocks, and there `begin` may be a column name
      if (word === 'BEGIN') depth += mysql || depth === 0 ? 1 : 0;
      else if (depth === 0) continue;
      else if (word === 'CASE') depth++;
      // END IF/LOOP/WHILE/REPEAT close blocks that are not counted
      else if (word === 'END' || word.endsWith('CASE') || !mysql) depth--;
    }
    counted = buffer.length;
    return depth > 0;
  };

  /** Consumes the token at `i` and returns its length, or 0 when more input is needed to decide */
  const step = (s: string, i: number, eof: boolean): number => {
    const c = s[i];
    const next = s[i + 1];
    const needsNext = next === undefined && !eof;

    if (lineComment) {
      if (c === '\n' || c === '\r') {
        lineComment = false;
        return put(c, 'c');
      }
      return put(c, 'm');
    }

    if (blockDepth > 0) {
      if ((c === '*' || (pg && c === '/')) && needsNext) return 0;
      if (c === '*' && next === '/') {
        blockDepth--;
        return put('*/', 'm');
      }
      if (pg && c === '/' && next === '*') {
        blockDepth++;
        return put('/*', 'm');
      }
      return put(c, 'm');
    }

    if (dollarTag) {
      if (s.startsWith(dollarTag, i)) {
        const length = put(dollarTag, 'q');
        dollarTag = '';
        return length;
      }
      if (!eof && dollarTag.startsWith(s.slice(i, i + dollarTag.length))) return 0;
      return put(c, 'q');
    }

    if (quote) {
      if (c === '\\' && backslash) return needsNext ? 0 : put(s.slice(i, i + 2), 'q');
      if (c !== quote) return put(c, 'q');
      // ']' has no doubled form
      if (quote !== ']') {
        if (needsNext) return 0;
        if (next === quote) return put(c + next, 'q');
      }
      quote = '';
      return put(c, 'q');
    }

    if (versionDigits) {
      if (c >= '0' && c <= '9') return put(c, 'x');
      versionDigits = false;
    }

    if (splitting && mysql && lineBlank && !executable && (c === 'd' || c === 'D')) {
      const word = s.slice(i, i + 9).toUpperCase();
      if (!eof && word.length < 9 && 'DELIMITER'.startsWith(word)) return 0;
      if (word === 'DELIMITER') {
        let lineEnd = i;
        while (lineEnd < s.length && s[lineEnd] !== '\n' && s[lineEnd] !== '\r') lineEnd++;
        if (lineEnd === s.length && !eof) return 0;
        const directive = /^DELIMITER[ \t]+(\S+)[ \t]*$/i.exec(s.slice(i, lineEnd));
        // Inside a statement, a delimiter on the line ends it: a column may be called delimiter
        if (directive && (!s.slice(i, lineEnd).includes(delimiter) || !hasExecutableSql(buffer, dialect))) {
          delimiter = directive[1];
          // The directive takes its newline with it
          const length = lineEnd - i + (lineEnd < s.length ? 1 : 0);
          offset += length;
          if (!buffer.trim()) start = offset;
          return length;
        }
      }
    }

    if (splitting && !executable && c === delimiter[0]) {
      const found = s.slice(i, i + delimiter.length);
      if (found === delimiter && !(delimiter === ';' && !pg && inRoutineBody())) {
        offset += delimiter.length;
        emit();
        return delimiter.length;
      }
      if (!eof && found.length < delimiter.length && delimiter.startsWith(found)) return 0;
    }

    if (executable && c === '*') {
      if (needsNext) return 0;
      if (next === '/') {
        executable = false;
        return put('*/', 'x');
      }
    }

    if (c === '/') {
      if (needsNext) return 0;
      if (next === '*') {
        if (mysql) {
          const head = s.slice(i, i + 4);
          if (!eof && head.length < 4 && ('/*!'.startsWith(head) || '/*M!'.startsWith(head))) return 0;
          const marker = head.startsWith('/*!') ? '/*!' : head === '/*M!' ? head : '';
          if (marker) {
            executable = versionDigits = true;
            return put(marker, 'x');
          }
        }
        blockDepth = 1;
        blockStart = offset;
        return put('/*', 'm');
      }
    }

    if (c === '-') {
      if (needsNext) return 0;
      if (next === '-') {
        const after = s[i + 2];
        if (mysql && after === undefined && !eof) return 0;
        // MySQL: "1--1" is arithmetic
        if (!mysql || after === undefined || after <= ' ' || after === '\x7f') {
          lineComment = true;
          return put('--', 'm');
        }
      }
    }

    if (c === '#' && mysql) {
      lineComment = true;
      return put(c, 'm');
    }

    if (c === "'" || c === '"' || (c === '`' && !pg) || (c === '[' && dialect === 'sqlite')) {
      quote = c === '[' ? ']' : c;
      // PostgreSQL escapes with a backslash only in E'...'
      backslash =
        (mysql && c !== '`') ||
        (pg && c === "'" && (prev1 === 'E' || prev1 === 'e') && !IDENT_CHAR.test(prev2));
      return put(c, 'q');
    }

    if (c === '$' && pg && !IDENT_CHAR.test(prev1)) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(s)?.[0];
      if (tag) {
        dollarTag = tag;
        return put(tag, 'q');
      }
      DOLLAR_TAG_PREFIX.lastIndex = i;
      if (!eof && DOLLAR_TAG_PREFIX.test(s)) return 0;
    }

    return put(c, 'c');
  };

  const run = (eof: boolean, until?: () => boolean) => {
    let i = 0;
    while (i < pending.length && !until?.()) {
      const length = step(pending, i, eof);
      if (length === 0) break;
      i += length;
    }
    pending = pending.slice(i);
  };

  return {
    feed(chunk: string, until?: () => boolean) {
      pending += chunk;
      run(false, until);
    },
    flush(until?: () => boolean) {
      run(true, until);
      const unclosedCommentAt = blockDepth > 0 ? blockStart : -1;
      emit();
      pending = quote = dollarTag = '';
      lineComment = executable = versionDigits = false;
      blockDepth = 0;
      return { unclosedCommentAt };
    },
  };
}

/** Incremental splitter: `onStatement` gets every non-blank piece, including comment-only ones */
export function createStatementSplitter(
  dialect: SplitDialect,
  onStatement: (statement: SqlStatementSpan) => void
) {
  const scanner = createScanner(dialect, { delimiter: ';', onStatement });
  return {
    feed: (chunk: string) => scanner.feed(chunk),
    flush: () => void scanner.flush(),
  };
}

export function splitSqlStatementSpans(sql: string, dialect: SplitDialect = 'mysql'): SqlStatementSpan[] {
  const spans: SqlStatementSpan[] = [];
  const splitter = createStatementSplitter(dialect, (statement) => spans.push(statement));
  splitter.feed(sql);
  splitter.flush();
  return spans;
}

/** Statements to execute: blank and comment-only pieces are left out */
export function splitSqlStatements(sql: string, dialect: SplitDialect = 'mysql'): string[] {
  return splitSqlStatementSpans(sql, dialect)
    .map((span) => span.text)
    .filter((text) => hasExecutableSql(text, dialect));
}

/**
 * `sql` with comments, strings and quoted identifiers blanked, so only real keywords remain. The body
 * of a MySQL executable comment is code and stays, unless `executableBodies` is false: the server
 * skips it when its version is too old, so it cannot be relied on to limit a statement.
 */
export function maskSql(sql: string, dialect: SplitDialect = 'mysql', executableBodies = true): string {
  let kinds = '';
  const scanner = createScanner(dialect, { delimiter: '', onKind: (k) => (kinds += k) });
  scanner.feed(sql);
  scanner.flush();
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const visible = kinds[i] === 'c' || (executableBodies && kinds[i] === 'e');
    out += visible || c === '\n' || c === '\r' ? c : ' ';
  }
  return out;
}

/** Drops leading comments; MySQL executable comments are statements and stay */
export function stripLeadingComments(sql: string, dialect: SplitDialect = 'mysql'): string {
  if (!sql) return '';
  const text = sql.trim();
  let position = 0;
  let codeAt = -1;
  const scanner = createScanner(dialect, {
    delimiter: '',
    onKind: (kinds) => {
      const isCode = kinds[0] !== 'm' && text.slice(position, position + kinds.length).trim() !== '';
      if (codeAt < 0 && isCode) codeAt = position;
      position += kinds.length;
    },
  });
  // Stops at the first code, so a long statement is not scanned twice
  const found = () => codeAt >= 0;
  scanner.feed(text, found);
  const { unclosedCommentAt } = scanner.flush(found);
  if (codeAt >= 0) return text.slice(codeAt);
  // An unterminated comment is not dropped: the server should report it
  return unclosedCommentAt >= 0 ? text.slice(unclosedCommentAt) : '';
}

export function hasExecutableSql(sql: string, dialect: SplitDialect = 'mysql'): boolean {
  return stripLeadingComments(sql, dialect).length > 0;
}
