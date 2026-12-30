import type { WorkspaceTab } from '../../../shared/types/workspace';

/** The session a tab works on, read in the order the tab views read it */
export const tabSession = (tab: WorkspaceTab): string =>
  (tab.data?.sessionId as string) || tab.sessionId || (tab.connectionId as string) || '';

/** "<holders> have open transactions. <ending> will roll them back."; null without a holder */
export function rollbackText(holders: string[], ending: string): string | null {
  if (holders.length === 0) return null;
  if (holders.length > 1) {
    return `${holders.slice(0, -1).join(', ')} and ${holders.at(-1)} have open transactions. ${ending} will roll them back.`;
  }
  return `${holders[0]} has an open transaction. ${ending} will roll it back.`;
}

/** The titles, in quotes, of the tabs among `editorIds` */
export const titlesOf = (tabs: WorkspaceTab[], editorIds: string[]): string[] =>
  tabs.filter((t) => editorIds.includes(t.id)).map((t) => `"${t.title}"`);

/**
 * What giving up the connections of these SQL tabs rolls back, in words; null if nothing or it cannot
 * be known. A transaction on the connection SQLite tabs share stays open, so it does not count.
 */
export async function tabTransactionsText(
  sessionIds: string[],
  tabs: WorkspaceTab[],
  ending: string
): Promise<string | null> {
  const answers = await Promise.all(
    sessionIds.map(async (id) => {
      try {
        return (await window.unwalldbApi.connection.openTransactions(id)).editorIds;
      } catch {
        return [];
      }
    })
  );
  return rollbackText(titlesOf(tabs, answers.flat()), ending);
}
