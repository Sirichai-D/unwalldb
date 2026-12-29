// The panel's conversation: what earlier turns are sent back with a request. Memory only, never disk.
import { maskPasswords } from '../../../shared/sql/mask-passwords';
import type { AiConversation, AiTurn } from '../../../shared/types/ai';

/** Turns sent in full */
const KEEP = 3;
/** Unfolded turns at which the oldest are folded into the summary, so that is one extra call every 3 sends */
const COMPACT_AT = 6;
const MAX_SUMMARY = 1500;
const MAX_LINE_PART = 120;

export interface Conversation {
  /** The connection and database it belongs to */
  target: string;
  /** Settings version its turns were written under */
  version?: number;
  summary: string;
  /** Finished turns not folded into the summary, oldest first */
  turns: AiTurn[];
}

export const targetOf = (sessionId: string, database?: string) => JSON.stringify([sessionId, database ?? '']);

export const newConversation = (target: string): Conversation => ({ target, summary: '', turns: [] });

export const isEmpty = (c: Conversation) => !c.summary && c.turns.length === 0;

// masked before cutting: a password cut in half would no longer be recognised
const firstLine = (text: string) => maskPasswords(text).trim().split('\n')[0].trim().slice(0, MAX_LINE_PART);

function localLine(turn: AiTurn): string {
  const asked = turn.mode === 'text-to-sql' ? turn.prompt : turn.sql;
  const { sql, explanation, suggestions } = turn.reply;
  return `- ${firstLine(asked)} → ${firstLine(sql || explanation || suggestions?.[0] || '')}`;
}

/** The summary with a line per turn added; the oldest text goes first when it is too long */
export const summarize = (summary: string, turns: AiTurn[]) =>
  [summary, ...turns.map(localLine)].filter(Boolean).join('\n').slice(-MAX_SUMMARY);

export function historyOf(c: Conversation): AiConversation | undefined {
  if (isEmpty(c)) return undefined;
  const summary = summarize(c.summary, c.turns.slice(0, -KEEP));
  return { ...(summary ? { summary } : {}), turns: c.turns.slice(-KEEP) };
}

/** The turns to fold before the next request, if it is time */
export const turnsToFold = (c: Conversation): AiTurn[] => (c.turns.length >= COMPACT_AT ? c.turns.slice(0, -KEEP) : []);
