import React, { useState, useEffect, useCallback } from 'react';
import './WindowControls.css';

export const WindowControls: React.FC = () => {
  const [isMaximized, setIsMaximized] = useState<boolean>(false);

  // Sync isMaximized state with Electron process
  useEffect(() => {
    let isMounted = true;

    // Check initial state
    if (window.unwalldbApi?.window?.isMaximized) {
      window.unwalldbApi.window
        .isMaximized()
        .then((maximized) => {
          if (isMounted) setIsMaximized(maximized);
        })
        .catch((err) => {
          console.warn('[WindowControls] Failed to check isMaximized state:', err);
        });
    }

    // Subscribe to maximize/restore events
    let unsubscribe: (() => void) | undefined;
    if (window.unwalldbApi?.window?.onMaximizeChange) {
      unsubscribe = window.unwalldbApi.window.onMaximizeChange((maximized: boolean) => {
        if (isMounted) setIsMaximized(maximized);
      });
    }

    return () => {
      isMounted = false;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  const handleMinimize = useCallback(() => {
    window.unwalldbApi?.window?.minimize?.();
  }, []);

  const handleToggleMaximize = useCallback(() => {
    if (isMaximized) {
      window.unwalldbApi?.window?.unmaximize?.();
    } else {
      window.unwalldbApi?.window?.maximize?.();
    }
  }, [isMaximized]);

  const handleClose = useCallback(() => {
    window.unwalldbApi?.window?.close?.();
  }, []);

  return (
    <div className="window-controls-container app-no-drag-region" data-testid="window-controls">
      {/* Minimize Button */}
      <button
        type="button"
        className="win-btn win-btn-minimize"
        data-testid="window-minimize"
        onClick={handleMinimize}
        title="Minimize"
        aria-label="Minimize Window"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <line x1="0" y1="5" x2="10" y2="5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>

      {/* Maximize / Restore Button */}
      <button
        type="button"
        className="win-btn win-btn-maximize"
        data-testid="window-maximize"
        onClick={handleToggleMaximize}
        title={isMaximized ? 'Restore' : 'Maximize'}
        aria-label={isMaximized ? 'Restore Window' : 'Maximize Window'}
      >
        {isMaximized ? (
          /* Windows Restore Down glyph: a front square, and the top and right edges of one behind it */
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="0.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
            <path d="M2.5 2.5v-2h7v7h-2" fill="none" stroke="currentColor" strokeWidth="1" />
          </svg>
        ) : (
          /* Windows 11 Maximize Glyph (Single Rectangle) */
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        )}
      </button>

      {/* Close Button (Windows 11 Red Hover) */}
      <button
        type="button"
        className="win-btn win-btn-close"
        data-testid="window-close"
        onClick={handleClose}
        title="Close"
        aria-label="Close Window"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <line x1="0" y1="0" x2="10" y2="10" stroke="currentColor" strokeWidth="1" />
          <line x1="10" y1="0" x2="0" y2="10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
};
