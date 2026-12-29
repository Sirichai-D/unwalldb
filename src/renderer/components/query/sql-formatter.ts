/**
 * Zero-Dependency SQL Formatter Helper (Phase 3 - Choice A)
 * Uppercases SQL keywords while preserving string literals, quoted identifiers, and comments,
 * and formats major SQL clauses across readable lines.
 */

const SQL_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'TABLE',
  'DATABASE',
  'INDEX',
  'VIEW',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'OUTER',
  'ON',
  'GROUP',
  'BY',
  'ORDER',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'ALL',
  'AS',
  'DISTINCT',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'IN',
  'EXISTS',
  'BETWEEN',
  'LIKE',
  'IS',
  'NULL',
  'NOT',
  'PRIMARY',
  'KEY',
  'FOREIGN',
  'REFERENCES',
  'DEFAULT',
  'ASC',
  'DESC',
  'RETURNING',
  'WITH',
]);

const FUNCTION_KEYWORDS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);

const SINGLE_CLAUSE_BREAKS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'JOIN',
  'SET',
  'VALUES',
  'UNION',
]);

const INDENTED_CLAUSES = new Set(['AND', 'OR', 'ON']);

type TokenKind = 'word' | 'string' | 'comment' | 'number' | 'punct' | 'whitespace';

interface SqlToken {
  kind: TokenKind;
  value: string;
}

function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // Whitespace
    if (/\s/.test(ch)) {
      let start = i;
      while (i < len && /\s/.test(sql[i])) i++;
      tokens.push({ kind: 'whitespace', value: sql.slice(start, i) });
      continue;
    }

    // Line comment --
    if (ch === '-' && next === '-') {
      const start = i;
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      tokens.push({ kind: 'comment', value: sql.slice(start, i) });
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      if (i < len) i += 2;
      tokens.push({ kind: 'comment', value: sql.slice(start, i) });
      continue;
    }

    // Single-quoted, double-quoted, or backtick literal/identifier
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const start = i;
      i++;
      while (i < len) {
        if (sql[i] === '\\' && quote === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i++;
          if (i < len && sql[i] === quote) {
            i++;
            continue;
          }
          break;
        }
        i++;
      }
      tokens.push({ kind: 'string', value: sql.slice(start, i) });
      continue;
    }

    // Word / identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(sql[i])) i++;
      tokens.push({ kind: 'word', value: sql.slice(start, i) });
      continue;
    }

    // Number
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < len && /[0-9.]/.test(sql[i])) i++;
      tokens.push({ kind: 'number', value: sql.slice(start, i) });
      continue;
    }

    // Multi-character operators
    const two = ch + next;
    if (two === '<>' || two === '<=' || two === '>=' || two === '!=' || two === '::' || two === '||') {
      tokens.push({ kind: 'punct', value: two });
      i += 2;
      continue;
    }

    // Single punctuation/operator
    tokens.push({ kind: 'punct', value: ch });
    i++;
  }

  return tokens;
}

/**
 * Formats SQL by uppercasing keywords and breaking major clauses cleanly onto new lines.
 */
export function formatSql(sql: string): string {
  if (!sql || sql.trim() === '') {
    return '';
  }

  const rawTokens = tokenizeSql(sql).filter((t) => t.kind !== 'whitespace');
  if (rawTokens.length === 0) {
    return '';
  }

  // Normalize keyword casing unless preceded by a dot (member access like t.key)
  const tokens: SqlToken[] = rawTokens.map((tok, idx) => {
    if (tok.kind === 'word') {
      const prev = idx > 0 ? rawTokens[idx - 1] : null;
      const upper = tok.value.toUpperCase();
      if (SQL_KEYWORDS.has(upper) && !(prev && prev.kind === 'punct' && prev.value === '.')) {
        return { kind: 'word', value: upper };
      }
    }
    return tok;
  });

  const out: string[] = [];
  let parenDepth = 0;
  let currentLineEmpty = true;

  const pushNewLine = (indent = '') => {
    while (out.length > 0 && out[out.length - 1] === ' ') {
      out.pop();
    }
    if (out.length > 0 && !out[out.length - 1].endsWith('\n')) {
      out.push('\n');
    }
    if (indent && out.length > 0) {
      out.push(indent);
    }
    currentLineEmpty = indent.length === 0;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const next = i + 1 < tokens.length ? tokens[i + 1] : null;

    if (tok.kind === 'comment') {
      if (!currentLineEmpty) {
        out.push(' ');
      }
      out.push(tok.value);
      currentLineEmpty = false;
      if (tok.value.startsWith('--')) {
        pushNewLine();
      }
      continue;
    }

    if (tok.kind === 'punct') {
      if (tok.value === ';') {
        while (out.length > 0 && out[out.length - 1] === ' ') {
          out.pop();
        }
        out.push(';');
        currentLineEmpty = false;
        if (next) {
          pushNewLine();
          out.push('\n');
          currentLineEmpty = true;
        }
        continue;
      }

      if (tok.value === ',' || tok.value === ')') {
        while (out.length > 0 && out[out.length - 1] === ' ') {
          out.pop();
        }
        out.push(tok.value);
        if (tok.value === ')') {
          parenDepth = Math.max(0, parenDepth - 1);
        }
        currentLineEmpty = false;
        continue;
      }

      if (tok.value === '.') {
        while (out.length > 0 && out[out.length - 1] === ' ') {
          out.pop();
        }
        out.push('.');
        currentLineEmpty = false;
        continue;
      }

      if (tok.value === '(') {
        const isFunctionCall =
          prev &&
          prev.kind === 'word' &&
          (FUNCTION_KEYWORDS.has(prev.value) || !SQL_KEYWORDS.has(prev.value));
        const noSpaceBefore =
          currentLineEmpty ||
          isFunctionCall ||
          (prev && prev.kind === 'punct' && (prev.value === '(' || prev.value === '.'));

        if (!noSpaceBefore && out.length > 0 && out[out.length - 1] !== ' ') {
          out.push(' ');
        }
        out.push('(');
        parenDepth++;
        currentLineEmpty = false;
        continue;
      }

      // General punctuation/operators
      const attachToPrev =
        currentLineEmpty ||
        (prev && prev.kind === 'punct' && (prev.value === '(' || prev.value === '.'));
      if (!attachToPrev) {
        out.push(' ');
      }
      out.push(tok.value);
      currentLineEmpty = false;
      continue;
    }

    // Handle multi-word clause breaks at top level (parenDepth === 0)
    if (tok.kind === 'word' && parenDepth === 0) {
      const upper = tok.value;
      const nextUpper = next && next.kind === 'word' ? next.value : '';
      const nextNext = i + 2 < tokens.length ? tokens[i + 2] : null;
      const nextNextUpper = nextNext && nextNext.kind === 'word' ? nextNext.value : '';

      // Two/three-word join and group/order clauses
      const isGroupOrOrder = (upper === 'GROUP' || upper === 'ORDER') && nextUpper === 'BY';
      const isOuterJoin =
        (upper === 'LEFT' || upper === 'RIGHT' || upper === 'FULL') &&
        nextUpper === 'OUTER' &&
        nextNextUpper === 'JOIN';
      const isTwoWordJoin =
        (upper === 'LEFT' || upper === 'RIGHT' || upper === 'INNER' || upper === 'FULL') &&
        nextUpper === 'JOIN';

      if (isGroupOrOrder) {
        if (out.length > 0 && !currentLineEmpty) pushNewLine();
        out.push(`${upper} BY`);
        i += 1;
        currentLineEmpty = false;
        continue;
      }

      if (isOuterJoin) {
        if (out.length > 0 && !currentLineEmpty) pushNewLine();
        out.push(`${upper} OUTER JOIN`);
        i += 2;
        currentLineEmpty = false;
        continue;
      }

      if (isTwoWordJoin) {
        if (out.length > 0 && !currentLineEmpty) pushNewLine();
        out.push(`${upper} JOIN`);
        i += 1;
        currentLineEmpty = false;
        continue;
      }

      const isDeleteFrom = upper === 'FROM' && prev?.kind === 'word' && prev.value === 'DELETE';

      if (SINGLE_CLAUSE_BREAKS.has(upper) && !isDeleteFrom) {
        if (out.length > 0 && !currentLineEmpty) {
          pushNewLine();
        }
        out.push(upper);
        currentLineEmpty = false;
        continue;
      }

      if (INDENTED_CLAUSES.has(upper)) {
        if (out.length > 0 && !currentLineEmpty) {
          pushNewLine('  ');
        }
        out.push(upper);
        currentLineEmpty = false;
        continue;
      }
    }

    // Normal token spacing
    const suppressSpace =
      currentLineEmpty ||
      (prev &&
        prev.kind === 'punct' &&
        (prev.value === '(' || prev.value === '.' || prev.value === '::'));

    if (!suppressSpace) {
      out.push(' ');
    }
    out.push(tok.value);
    currentLineEmpty = false;
  }

  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}
