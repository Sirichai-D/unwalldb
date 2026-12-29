import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import './DialogShell.css';

export interface DialogShellProps {
  isOpen: boolean;
  title: React.ReactNode;
  titleId: string;
  descriptionId?: string;
  size?: 'sm' | 'md' | 'lg';
  targetSummary?: React.ReactNode;
  isBusy?: boolean;
  isDirty?: boolean;
  onRequestClose: (reason: 'close-button' | 'escape' | 'backdrop') => void;
  allowBackdropClose?: boolean;
  footer?: React.ReactNode;
  className?: string;
  dataTestId?: string;
  closeButtonTestId?: string;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter(
    (el) =>
      !el.hasAttribute('disabled') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      el.style.display !== 'none' &&
      el.style.visibility !== 'hidden'
  );
}

export const DialogShell: React.FC<DialogShellProps> = ({
  isOpen,
  title,
  titleId,
  descriptionId,
  size = 'md',
  targetSummary,
  isBusy = false,
  isDirty = false,
  onRequestClose,
  allowBackdropClose = false,
  footer,
  className = '',
  dataTestId,
  closeButtonTestId,
  initialFocusRef,
  children,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      wasOpenRef.current = true;

      const focusTarget = initialFocusRef?.current;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus();
      } else if (dialogRef.current) {
        const focusables = getFocusableElements(dialogRef.current);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else {
          dialogRef.current.focus();
        }
      }
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }, [isOpen, initialFocusRef]);

  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        if (prev && prev.isConnected && typeof prev.focus === 'function') {
          prev.focus();
        }
      }
    };
  }, []);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!isBusy) {
        onRequestClose('escape');
      }
      return;
    }

    if (e.key === 'Tab' && dialogRef.current) {
      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length === 0) {
        e.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !dialogRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (allowBackdropClose && !isBusy && !isDirty) {
      onRequestClose('backdrop');
    }
  };

  return (
    <div className="dialog-shell-backdrop" onClick={handleBackdropClick}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        data-testid={dataTestId}
        className={`dialog-shell dialog-shell--${size} ${className}`.trim()}
        onKeyDown={handleKeyDown}
      >
        <div className="dialog-shell-header">
          <div className="dialog-shell-title-group">
            <h2 id={titleId} className="dialog-shell-title">
              {title}
            </h2>
            {targetSummary && (
              <div className="dialog-shell-target-summary">{targetSummary}</div>
            )}
          </div>
          <button
            type="button"
            className="dialog-shell-close-btn"
            disabled={isBusy}
            aria-label={isBusy ? 'Cannot close while operation is in progress' : 'Close dialog'}
            data-testid={closeButtonTestId}
            onClick={() => {
              if (!isBusy) onRequestClose('close-button');
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="dialog-shell-body">{children}</div>

        {footer && <div className="dialog-shell-footer">{footer}</div>}
      </div>
    </div>
  );
};
