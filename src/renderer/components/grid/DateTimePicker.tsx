import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

export type PickerKind = 'date' | 'datetime' | 'time';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

interface Parts {
  date: string | null; // YYYY-MM-DD
  time: [number, number, number];
}

/** Picker value ('YYYY-MM-DD', 'YYYY-MM-DDTHH:MM:SS', 'HH:MM:SS' or '') into its parts */
function parse(value: string, kind: PickerKind): Parts {
  const date = kind === 'time' ? null : (/^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] ?? null);
  const t = /(\d{2}):(\d{2})(?::(\d{2}))?/.exec(kind === 'date' ? '' : value.split('T').pop() ?? '');
  return { date, time: t ? [Number(t[1]), Number(t[2]), Number(t[3] ?? 0)] : [0, 0, 0] };
}

function format(parts: Parts, kind: PickerKind): string {
  const time = parts.time.map(pad).join(':');
  if (kind === 'time') return time;
  if (kind === 'date') return parts.date ?? '';
  return `${parts.date}T${time}`;
}

export interface DateTimePickerProps {
  kind: PickerKind;
  /** The current value in picker form, '' when the cell holds no date */
  value: string;
  /** The cell the popover opens under */
  anchor: HTMLElement | null;
  /** A value was chosen, in picker form; done: the popover should close */
  onPick: (value: string, done: boolean) => void;
  onClose: () => void;
  /** The focus left both the popover and the cell editor */
  onFocusOut: (next: Element | null) => void;
  popoverRef: React.RefObject<HTMLDivElement | null>;
}

const TIME_LIMITS = [23, 59, 59];
const TIME_LABELS = ['Hours', 'Minutes', 'Seconds'];

export const DateTimePicker: React.FC<DateTimePickerProps> = ({ kind, value, anchor, onPick, onClose, onFocusOut, popoverRef }) => {
  const parts = parse(value, kind);
  const today = new Date();
  const todayYmd = ymd(today.getFullYear(), today.getMonth(), today.getDate());
  const start = parts.date ? parts.date.split('-').map(Number) : [today.getFullYear(), today.getMonth() + 1];
  const [view, setView] = useState<{ y: number; m: number }>({ y: start[0], m: start[1] - 1 });
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  // What the calendar area shows: days of a month, the months of a year, or twelve years
  const [mode, setMode] = useState<'days' | 'months' | 'years'>('days');
  // A decade and a year either side, as twelve cells
  const decade = Math.floor(view.y / 10) * 10;
  // A date typed in the text box brings its month into view
  useEffect(() => {
    if (!parts.date) return;
    const [y, m] = parts.date.split('-').map(Number);
    setView({ y, m: m - 1 });
    setMode('days');
  }, [parts.date]);

  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!anchor || !el) return;
    const r = anchor.getBoundingClientRect();
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    const below = r.bottom + 4;
    const top = below + h > window.innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : below;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    setPos({ top, left });
  }, [anchor, kind]);

  const emit = (next: Parts, done: boolean) => onPick(format(next, kind), done);
  const withDate = (date: string) => ({ ...parts, date });

  const pickDay = (date: string) => emit(withDate(date), kind === 'date');
  const now = () => {
    const d = new Date();
    emit(
      { date: ymd(d.getFullYear(), d.getMonth(), d.getDate()), time: [d.getHours(), d.getMinutes(), d.getSeconds()] },
      kind === 'date'
    );
    setView({ y: d.getFullYear(), m: d.getMonth() });
  };
  const setTime = (i: number, n: number) => {
    const time = [...parts.time] as Parts['time'];
    time[i] = ((n % (TIME_LIMITS[i] + 1)) + TIME_LIMITS[i] + 1) % (TIME_LIMITS[i] + 1);
    emit({ date: parts.date ?? todayYmd, time }, false);
  };
  const timeValue = (i: number) => parts.time[i];
  const selected = parts.date ? { y: Number(parts.date.slice(0, 4)), m: Number(parts.date.slice(5, 7)) - 1 } : null;
  const shiftMonth = (delta: number) =>
    setView(({ y, m }) => ({ y: y + Math.floor((m + delta) / 12), m: (((m + delta) % 12) + 12) % 12 }));

  // Six weeks from the Sunday on or before the 1st
  const first = new Date(view.y, view.m, 1);
  const days = Array.from({ length: 42 }, (_, i) => new Date(view.y, view.m, 1 - first.getDay() + i));

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return createPortal(
    <div
      ref={popoverRef}
      className={`dt-picker dt-picker-${kind}`}
      data-testid="dt-picker"
      role="dialog"
      aria-label={kind === 'time' ? 'Pick a time' : 'Pick a date'}
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
      // Clicks keep the focus in the cell's text box, except in the time fields
      onMouseDown={(e) => {
        e.stopPropagation();
        if (!(e.target as HTMLElement).closest('input')) e.preventDefault();
      }}
      // React events bubble from the portal to the cell: they are not clicks on the cell
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={handleKeyDown}
      onBlur={(e) => {
        const next = e.relatedTarget as Element | null;
        if (!next || !popoverRef.current?.contains(next)) onFocusOut(next);
      }}
    >
      <div className="dt-body">
      {kind !== 'time' && (
        <div className="dt-cal">
          {mode === 'days' ? (
            <div className="dt-picker-head">
              <button type="button" className="dt-nav" title="Previous year" aria-label="Previous year" onClick={() => shiftMonth(-12)}>
                <ChevronsLeft size={14} />
              </button>
              <button type="button" className="dt-nav" title="Previous month" aria-label="Previous month" data-testid="dt-prev-month" onClick={() => shiftMonth(-1)}>
                <ChevronLeft size={14} />
              </button>
              <span className="dt-title" data-testid="dt-title">
                <button type="button" className="dt-title-btn" data-testid="dt-title-month" title="Choose a month" onClick={() => setMode('months')}>
                  {MONTHS[view.m]}
                </button>{' '}
                <button type="button" className="dt-title-btn" data-testid="dt-title-year" title="Choose a year" onClick={() => setMode('years')}>
                  {view.y}
                </button>
              </span>
              <button type="button" className="dt-nav" title="Next month" aria-label="Next month" data-testid="dt-next-month" onClick={() => shiftMonth(1)}>
                <ChevronRight size={14} />
              </button>
              <button type="button" className="dt-nav" title="Next year" aria-label="Next year" onClick={() => shiftMonth(12)}>
                <ChevronsRight size={14} />
              </button>
            </div>
          ) : (
            <div className="dt-picker-head">
              <button
                type="button"
                className="dt-nav"
                title={mode === 'months' ? 'Previous year' : 'Earlier years'}
                aria-label={mode === 'months' ? 'Previous year' : 'Earlier years'}
                data-testid="dt-prev"
                onClick={() => shiftMonth(mode === 'months' ? -12 : -12 * 10)}
              >
                <ChevronLeft size={14} />
              </button>
              <span className="dt-title" data-testid="dt-title">
                {mode === 'months' ? (
                  <button type="button" className="dt-title-btn" data-testid="dt-title-year" title="Choose a year" onClick={() => setMode('years')}>
                    {view.y}
                  </button>
                ) : (
                  <span className="dt-title-range">
                    {decade} – {decade + 9}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="dt-nav"
                title={mode === 'months' ? 'Next year' : 'Later years'}
                aria-label={mode === 'months' ? 'Next year' : 'Later years'}
                data-testid="dt-next"
                onClick={() => shiftMonth(mode === 'months' ? 12 : 12 * 10)}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
          {mode === 'months' && (
            <div className="dt-pick-grid" data-testid="dt-months">
              {MONTHS.map((name, m) => {
                const cls = [
                  'dt-pick',
                  view.y === today.getFullYear() && m === today.getMonth() ? 'is-today' : '',
                  view.y === selected?.y && m === selected.m ? 'is-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={name}
                    type="button"
                    className={cls}
                    data-testid={`dt-month-${m + 1}`}
                    onClick={() => {
                      setView({ y: view.y, m });
                      setMode('days');
                    }}
                  >
                    {name.slice(0, 3)}
                  </button>
                );
              })}
            </div>
          )}
          {mode === 'years' && (
            <div className="dt-pick-grid" data-testid="dt-years">
              {Array.from({ length: 12 }, (_, i) => decade - 1 + i).map((y) => {
                const cls = [
                  'dt-pick',
                  y < decade || y > decade + 9 ? 'is-outside' : '',
                  y === today.getFullYear() ? 'is-today' : '',
                  y === selected?.y ? 'is-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={y}
                    type="button"
                    className={cls}
                    data-testid={`dt-year-${y}`}
                    onClick={() => {
                      setView({ y, m: view.m });
                      setMode('months');
                    }}
                  >
                    {y}
                  </button>
                );
              })}
            </div>
          )}
          {mode === 'days' && (
          <div className="dt-grid" role="grid">
            {WEEKDAYS.map((w) => (
              <span key={w} className="dt-weekday">
                {w}
              </span>
            ))}
            {days.map((d) => {
              const key = ymd(d.getFullYear(), d.getMonth(), d.getDate());
              const cls = [
                'dt-day',
                d.getMonth() !== view.m ? 'is-outside' : '',
                key === todayYmd ? 'is-today' : '',
                key === parts.date ? 'is-selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <button
                  key={key}
                  type="button"
                  className={cls}
                  data-testid={`dt-day-${key}`}
                  aria-pressed={key === parts.date}
                  onClick={() => pickDay(key)}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>
          )}
        </div>
      )}
      {kind !== 'date' && (
        <div className="dt-time" data-testid="dt-time">
          {TIME_LABELS.map((label, i) => (
            <TimeColumn key={label} index={i} label={label} value={timeValue(i)} onPick={(n) => setTime(i, n)} />
          ))}
        </div>
      )}
      </div>
      <div className="dt-foot">
        <button type="button" className="dt-link" data-testid="dt-now" onClick={now}>
          {kind === 'date' ? 'Today' : 'Now'}
        </button>
        {kind !== 'date' && (
          <button type="button" className="dt-done" data-testid="dt-done" onClick={onClose}>
            Done
          </button>
        )}
      </div>
    </div>,
    document.body
  );
};

const TIME_SHORT = ['HH', 'MM', 'SS'];

/** One scrolling column of hours, minutes or seconds; the chosen one stays in view */
const TimeColumn: React.FC<{ index: number; label: string; value: number; onPick: (n: number) => void }> = ({
  index,
  label,
  value,
  onPick,
}) => {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>('.is-selected');
    if (!list || !item) return;
    // the chosen value sits near the top, a couple of rows of context above it
    const target = item.offsetTop - list.clientHeight / 2 + item.offsetHeight / 2;
    list.scrollTo?.({ top: Math.max(0, target), behavior: 'smooth' });
  }, [value]);
  return (
    <div className="dt-time-col">
      <span className="dt-time-head" aria-hidden="true">
        {TIME_SHORT[index]}
      </span>
      <div
        ref={listRef}
        className="dt-time-list"
        role="listbox"
        aria-label={label}
        tabIndex={0}
        data-testid={`dt-time-${index}`}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            onPick(value + (e.key === 'ArrowDown' ? 1 : -1));
          }
        }}
      >
        {Array.from({ length: TIME_LIMITS[index] + 1 }, (_, n) => (
          <button
            key={n}
            type="button"
            role="option"
            aria-selected={n === value}
            tabIndex={-1}
            className={`dt-time-item${n === value ? ' is-selected' : ''}`}
            data-testid={`dt-time-${index}-${n}`}
            onClick={() => onPick(n)}
          >
            {pad(n)}
          </button>
        ))}
      </div>
    </div>
  );
};
