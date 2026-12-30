import { useEffect, useState } from 'react';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { useConnection } from '../../contexts/ConnectionContext';
import type { WorkspaceTab } from '../../../shared/types/workspace';
import { ConfirmDialog } from './ConfirmDialog';
import { rollbackText, tabSession, titlesOf } from './open-transactions';

export { tabSession };

const tabsWith = (count: number, what: string) => `${count} ${count === 1 ? 'tab' : 'tabs'} with ${what}`;

/** The transactions that ending a session would roll back, in words; null if there are none or it cannot be known */
async function openTransactionsText(sessionId: string, tabs: WorkspaceTab[], ending: string): Promise<string | null> {
  try {
    const open = await window.unwalldbApi.connection.openTransactions(sessionId);
    const names = titlesOf(tabs, open.editorIds);
    return rollbackText(names.length === 0 && open.shared ? ['This connection'] : names, ending);
  } catch {
    return null;
  }
}

/** For the question before a connection is deleted: the open transactions that would be rolled back */
export function DeleteTransactionWarning({ profileId }: { profileId: string }) {
  const { tabs } = useWorkspace();
  const { activeSessions } = useConnection();
  const [text, setText] = useState<string | null>(null);
  const sessionId = Array.from(activeSessions.values()).find((s) => s.profileId === profileId)?.sessionId;
  useEffect(() => {
    if (!sessionId) return;
    let stale = false;
    void openTransactionsText(sessionId, tabs, 'Deleting the connection').then((t) => !stale && setText(t));
    return () => {
      stale = true;
    };
    // asked once, when the question opens
  }, [sessionId]);
  return text && <p>{text}</p>;
}

/** Disconnect, asking first when a tab of that session has unsaved work, a running query or an open transaction */
export function useDisconnectGuard() {
  const { tabs, statusBarStateFor } = useWorkspace();
  const { disconnect } = useConnection();
  const [pending, setPending] = useState<{ risk: string | null; transactions: string | null; run: () => void } | null>(null);

  /** What closing these sessions would interrupt, or null */
  const workAtRisk = (belongs: (tab: WorkspaceTab) => boolean): string | null => {
    const mine = tabs.filter(belongs);
    const unsaved = mine.filter((t) => t.isDirty).length;
    const running = mine.filter((t) => statusBarStateFor(t.id).isQueryRunning).length;
    const parts = [
      ...(unsaved ? [tabsWith(unsaved, 'unsaved changes')] : []),
      ...(running ? [tabsWith(running, 'a running query, which will stop')] : []),
    ];
    return parts.length ? parts.join(' and ') : null;
  };

  const guardedDisconnect = async (sessionId: string, then?: () => void) => {
    const run = () => void disconnect(sessionId).then(then);
    const risk = workAtRisk((t) => tabSession(t) === sessionId);
    const transactions = await openTransactionsText(sessionId, tabs, 'Disconnecting');
    if (risk || transactions) setPending({ risk, transactions, run });
    else run();
  };

  const dialog = pending && (
    <ConfirmDialog
      title="Disconnect"
      confirmLabel={pending.transactions ? 'Disconnect anyway' : 'Disconnect'}
      onConfirm={() => {
        setPending(null);
        pending.run();
      }}
      onCancel={() => setPending(null)}
    >
      {pending.transactions && <p>{pending.transactions}</p>}
      {pending.risk && (
        <>
          This connection has {pending.risk}. Unsaved work stays in the tabs and can be saved
          after you connect again.{!pending.transactions && ' Open transactions roll back.'}
        </>
      )}
    </ConfirmDialog>
  );

  return { workAtRisk, guardedDisconnect, dialog };
}
