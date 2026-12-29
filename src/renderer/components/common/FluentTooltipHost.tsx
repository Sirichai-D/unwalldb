import React, { useState, useEffect, useRef } from 'react';
import './FluentTooltipHost.css';

interface TooltipState {
  text: string;
  top: number;
  left: number;
}

export const FluentTooltipHost: React.FC = () => {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const activeElRef = useRef<Element | null>(null);

  useEffect(() => {
    const restoreTitle = (el: Element | null) => {
      if (!el) return;
      const saved = el.getAttribute('data-fluent-tooltip');
      if (saved !== null && !el.hasAttribute('title')) {
        el.setAttribute('title', saved);
      }
    };

    const hideTooltip = () => {
      if (activeElRef.current) {
        restoreTitle(activeElRef.current);
        activeElRef.current = null;
      }
      setTooltip(null);
    };

    // `at`: the mouse, for a drawing (SVG), whose box can be far bigger than the shape under the mouse
    const showForElement = (target: EventTarget | null, at?: { x: number; y: number }) => {
      const node = target instanceof HTMLElement || target instanceof SVGElement ? target : null;
      const el = node?.closest?.('[title], [data-fluent-tooltip]') ?? null;

      if (!el) {
        hideTooltip();
        return;
      }

      if (el === activeElRef.current) return;

      if (activeElRef.current) {
        restoreTitle(activeElRef.current);
      }

      const rawText = el.getAttribute('title') ?? el.getAttribute('data-fluent-tooltip') ?? '';
      const text = rawText.trim();
      if (!text) {
        activeElRef.current = null;
        setTooltip(null);
        return;
      }

      if (el.hasAttribute('title')) {
        el.setAttribute('data-fluent-tooltip', rawText);
        el.removeAttribute('title');
      }

      activeElRef.current = el;

      const rect =
        el instanceof SVGElement && at ? { top: at.y, bottom: at.y + 12, left: at.x } : el.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      const margin = 8;
      const estHeight = 44;
      const estWidth = Math.min(320, Math.max(120, text.length * 7 + 20));

      let top = rect.bottom + 6;
      if (top + estHeight > vh - margin) {
        top = Math.max(margin, rect.top - estHeight - 6);
      }
      const left = Math.max(margin, Math.min(rect.left, vw - estWidth - margin));

      setTooltip({ text, top, left });
    };

    const handleMouseOver = (e: MouseEvent) => {
      showForElement(e.target, { x: e.clientX, y: e.clientY });
    };

    const handleMouseOut = (e: MouseEvent) => {
      const current = activeElRef.current;
      if (!current) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related && current.contains(related)) return;
      hideTooltip();
    };

    const handleFocusIn = (e: FocusEvent) => {
      showForElement(e.target);
    };

    const handleFocusOut = (e: FocusEvent) => {
      const current = activeElRef.current;
      if (!current) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related && current.contains(related)) return;
      hideTooltip();
    };

    const handleDismiss = () => {
      hideTooltip();
    };

    document.addEventListener('mouseover', handleMouseOver);
    document.addEventListener('mouseout', handleMouseOut);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('mousedown', handleDismiss);
    document.addEventListener('keydown', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);

    return () => {
      document.removeEventListener('mouseover', handleMouseOver);
      document.removeEventListener('mouseout', handleMouseOut);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('mousedown', handleDismiss);
      document.removeEventListener('keydown', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
      restoreTitle(activeElRef.current);
      activeElRef.current = null;
    };
  }, []);

  if (!tooltip) return null;

  return (
    <div
      className="fluent-tooltip-bubble"
      data-testid="fluent-tooltip-bubble"
      role="tooltip"
      style={{ top: tooltip.top, left: tooltip.left }}
    >
      {tooltip.text}
    </div>
  );
};
