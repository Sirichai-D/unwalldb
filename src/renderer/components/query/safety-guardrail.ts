/**
 * Production Safety Guardrail & Statement Extraction Helpers (Phase 3)
 * Safely strips strings and comments before inspecting SQL for destructive statements.
 */

import { maskSql, splitSqlStatementSpans, toSplitDialect } from '../../../shared/sql/statement-splitter';
import type { DatabaseDialect } from '../../../shared/types/connection';

export interface DangerousSqlAnalysis {
  isDangerous: boolean;
  reasons: string[];
  matchedStatements: string[];
}

/**
 * Strips SQL comments and string/identifier quotes, replacing them with spaces so keywords inside
 * literals or comments do not cause false positives.
 */
export function stripCommentsAndStrings(sql: string, dialect: DatabaseDialect = 'mysql'): string {
  return maskSql(sql, toSplitDialect(dialect));
}

/**
 * Extracts the SQL statement located at `cursorOffset` (respecting quotes and comments).
 * Falls back to the last non-empty statement when cursor is in trailing whitespace.
 */
export function extractStatementAtCursor(
  sql: string,
  cursorOffset: number,
  dialect: DatabaseDialect = 'mysql'
): string {
  if (!sql || sql.trim() === '') return '';
  const spans = splitSqlStatementSpans(sql, toSplitDialect(dialect));
  if (spans.length === 0) return '';

  const clampedOffset = Math.max(0, Math.min(cursorOffset, sql.length));
  for (const span of spans) {
    if (clampedOffset >= span.start && clampedOffset <= span.end) {
      return span.text;
    }
  }

  // If cursor is in whitespace after a semicolon, pick the nearest preceding statement or last
  for (let i = spans.length - 1; i >= 0; i--) {
    if (clampedOffset >= spans[i].start) {
      return spans[i].text;
    }
  }

  return spans[spans.length - 1].text;
}

/**
 * Analyzes SQL statements to detect dangerous operations intended for production guardrails:
 * - DROP
 * - TRUNCATE
 * - DELETE without WHERE
 * - UPDATE ... SET without WHERE
 */
export function analyzeDangerousSql(
  sql: string,
  dialect: DatabaseDialect = 'mysql'
): DangerousSqlAnalysis {
  const spans = splitSqlStatementSpans(sql, toSplitDialect(dialect));
  const reasonsSet = new Set<string>();
  const matchedStatements: string[] = [];

  for (const span of spans) {
    const stripped = stripCommentsAndStrings(span.text, dialect).trim();
    if (!stripped) continue;
    // What may limit a statement: the server can skip the body of an executable comment
    const limiting = maskSql(span.text, toSplitDialect(dialect), false);

    let stmtMatched = false;

    if (/\bDROP\b/i.test(stripped)) {
      reasonsSet.add('DROP statement detected');
      stmtMatched = true;
    }

    if (/\bTRUNCATE\b/i.test(stripped)) {
      reasonsSet.add('TRUNCATE statement detected');
      stmtMatched = true;
    }

    if (
      /\bDELETE\b/i.test(stripped) &&
      !/\bON\s+DELETE\b/i.test(limiting) &&
      !/\bWHERE\b/i.test(limiting)
    ) {
      reasonsSet.add('DELETE without WHERE clause detected');
      stmtMatched = true;
    }

    if (
      /\bUPDATE\b/i.test(stripped) &&
      /\bSET\b/i.test(stripped) &&
      !/\bON\s+UPDATE\b/i.test(limiting) &&
      !/\bWHERE\b/i.test(limiting)
    ) {
      reasonsSet.add('UPDATE without WHERE clause detected');
      stmtMatched = true;
    }

    if (stmtMatched) {
      matchedStatements.push(span.text);
    }
  }

  const reasons = Array.from(reasonsSet);
  return {
    isDangerous: reasons.length > 0,
    reasons,
    matchedStatements,
  };
}
