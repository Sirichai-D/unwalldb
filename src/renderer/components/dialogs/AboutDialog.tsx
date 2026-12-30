import React, { useState } from 'react';
import type { RuntimeInfo, UpdateCheckResult } from '@shared/types/electron';
import { UnwallDbLogo, DialogShell } from '../common';
import './AboutDialog.css';

/** Windows 11 still reports itself as 10.0; only the build number tells them apart */
export function osLabel({ platform, osVersion, arch }: RuntimeInfo): string {
  if (platform === 'win32') {
    const build = Number(osVersion.split('.')[2]);
    return `Windows ${build >= 22000 ? '11' : '10'} (${osVersion}) ${arch}`;
  }
  return `${platform === 'darwin' ? 'macOS' : 'Linux'} ${osVersion} ${arch}`;
}

/** What Copy Info copies. The dialog shows the same lines, one block per paragraph. */
export function aboutText(version: string, runtime: RuntimeInfo): string {
  return `UnwallDB v${version}
Desktop Database Management Client

Created by
Sirichai Duangngoen & Pharadee Pantewan

© 2026 Sirichai Duangngoen, Pharadee Pantewan
License: MIT

Built with
Electron · React · CodeMirror · TanStack Virtual · Lucide
mysql2 · pg · mongodb · ssh2 · Node.js SQLite

Runtime
Electron ${runtime.electron} · Chromium ${runtime.chrome} · Node.js ${runtime.node} · ${osLabel(runtime)}`;
}

const HEADINGS = ['Created by', 'Built with', 'Runtime'];

export interface AboutDialogProps {
  version: string;
  onClose: () => void;
}

export const AboutDialog: React.FC<AboutDialogProps> = ({ version, onClose }) => {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [update, setUpdate] = useState<UpdateCheckResult | 'checking' | null>(null);
  const text = aboutText(version, window.unwalldbApi.app.runtime);
  const [[name, tagline], ...blocks] = text.split('\n\n').map((block) => block.split('\n'));

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  // Asked for by hand, so a version hidden from the status bar is still reported here
  const handleCheck = async () => {
    setUpdate('checking');
    try {
      setUpdate(await window.unwalldbApi.app.checkForUpdates());
    } catch {
      setUpdate({ status: 'error', message: 'Could not check for updates.' });
    }
  };

  const updateText =
    update === null
      ? ''
      : update === 'checking'
        ? 'Checking for updates...'
        : update.status === 'up-to-date'
          ? `You're up to date (v${version})`
          : update.status === 'update-available'
            ? `UnwallDB v${update.latestVersion} is available`
            : update.message;

  return (
    <DialogShell
      isOpen
      size="sm"
      title="About UnwallDB"
      titleId="about-dialog-title"
      dataTestId="about-dialog"
      closeButtonTestId="about-close-btn"
      allowBackdropClose={false}
      onRequestClose={onClose}
      footer={
        <>
          {copy === 'failed' && (
            <span className="about-copy-error" role="alert">
              Could not copy to the clipboard.
            </span>
          )}
          <button
            type="button"
            className="about-copy-btn"
            data-testid="about-check-update-btn"
            disabled={update === 'checking'}
            onClick={() => void handleCheck()}
          >
            Check for Updates
          </button>
          <button type="button" className="about-copy-btn" data-testid="about-copy-btn" onClick={() => void handleCopy()}>
            {copy === 'copied' ? 'Copied' : 'Copy Info'}
          </button>
        </>
      }
    >
      <div className="about-header">
        <UnwallDbLogo size={64} />
        <div>
          <div className="about-name">{name}</div>
          <div className="about-tagline">{tagline}</div>
        </div>
      </div>
      {blocks.map((lines) => (
        <div key={lines[0]} className="about-block">
          {lines.map((line) => (
            <div key={line} className={HEADINGS.includes(line) ? 'about-heading' : undefined}>
              {line}
            </div>
          ))}
        </div>
      ))}
      <div className="about-update" role="status" data-testid="about-update-status">
        {updateText && <span>{updateText}</span>}
        {update !== null && update !== 'checking' && update.status === 'update-available' && (
          <button
            type="button"
            className="about-copy-btn"
            data-testid="about-download-btn"
            onClick={() => void window.unwalldbApi.app.openReleasePage(update.releaseUrl)}
          >
            Download
          </button>
        )}
      </div>
    </DialogShell>
  );
};
