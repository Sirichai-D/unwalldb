import React, { useEffect, useRef } from 'react';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { useErModelScreen, type ErModelFileWriter } from './ErModelScreen';
import './phase6.css';

/** Asks where to save, so that a cancelled save is known; the text is written as UTF-8 */
const writeModelFile: ErModelFileWriter = async (content, defaultName) => {
  const { dialog, query } = window.unwalldbApi;
  const pick = await dialog!.pickSaveFile({
    title: 'Save ER Model',
    defaultPath: defaultName,
    // the only filter, for the dialog to add its extension to a name typed without one
    filters: [{ name: 'UnwallDB ER Model', extensions: ['craftmodel'] }],
  });
  if (pick.canceled || !pick.filePath) return { saved: false, error: pick.error };
  const res = await query.saveSqlFile({ filePath: pick.filePath, content });
  return { saved: res.success, error: res.error };
};

/** ER Diagram & Data Dictionary as a workspace tab */
export const ErDiagramTab: React.FC<{
  tabId: string;
  isActive: boolean;
  sessionId: string;
  database: string;
  dialect: DatabaseDialect;
}> = ({ tabId, isActive, sessionId, database, dialect }) => {
  const { setTabDirty, registerTabSaver } = useWorkspace();
  const er = useErModelScreen({
    isOpen: true,
    sessionId,
    database,
    initialTab: 'er',
    active: isActive,
    dialect,
    writeModelFile,
  });

  useEffect(() => setTabDirty(tabId, er.isDirty), [setTabDirty, tabId, er.isDirty]);

  // "Save" in the close prompt
  const saveRef = useRef(er.save);
  saveRef.current = er.save;
  useEffect(() => registerTabSaver(tabId, () => saveRef.current()), [registerTabSaver, tabId]);

  return <div className="p6-er-embedded">{er.view}</div>;
};
