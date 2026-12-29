import { useState } from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DataCell, pickerKind, toPickerValue, fromPickerValue } from '../../src/renderer/components/grid/DataCell';

const col = (type: string) => ({ name: 'd', type, nullable: true, isPrimaryKey: false }) as any;

describe('which columns get a picker', () => {
  it.each([
    ['DATE', 'date'],
    ['DATETIME', 'datetime'],
    ['DATETIME(3)', 'datetime'],
    ['TIMESTAMP', 'datetime'],
    ['TIMESTAMP WITHOUT TIME ZONE', 'datetime'],
    ['TIMESTAMPTZ', 'datetime'],
    ['TIME', 'time'],
    ['TIME(6)', 'time'],
    ['TIME WITH TIME ZONE', 'time'],
    ['TIMETZ', 'time'],
  ])('%s → %s', (type, kind) => expect(pickerKind(type)).toBe(kind));

  it.each(['VARCHAR(20)', 'INT', 'INTERVAL', 'YEAR', 'TEXT', 'DATERANGE'])('%s → none', (type) =>
    expect(pickerKind(type)).toBeNull()
  );
});

describe('picker values', () => {
  it('opens at the value in the cell', () => {
    expect(toPickerValue('2024-01-15', 'date')).toBe('2024-01-15');
    expect(toPickerValue('2024-01-15 10:30:45', 'datetime')).toBe('2024-01-15T10:30:45');
    expect(toPickerValue('2024-01-15 10:30:45.123+07', 'datetime')).toBe('2024-01-15T10:30:45');
    expect(toPickerValue('10:30:45', 'time')).toBe('10:30:45');
    expect(toPickerValue('', 'date')).toBe('');
    expect(toPickerValue('not a date', 'datetime')).toBe('');
  });

  it('writes what the database reads, keeping the time zone of the old value', () => {
    expect(fromPickerValue('2024-02-29', 'date', '2024-01-15')).toBe('2024-02-29');
    expect(fromPickerValue('2024-02-29T08:05', 'datetime', '')).toBe('2024-02-29 08:05:00');
    expect(fromPickerValue('2024-02-29T08:05:09', 'datetime', '2024-01-15 10:30:45')).toBe('2024-02-29 08:05:09');
    expect(fromPickerValue('2024-02-29T08:05:09', 'datetime', '2024-01-15 10:30:45.5+07')).toBe('2024-02-29 08:05:09+07');
    expect(fromPickerValue('2024-02-29T08:05:09', 'datetime', '2024-01-15 10:30:45-03:30')).toBe('2024-02-29 08:05:09-03:30');
    expect(fromPickerValue('08:05', 'time', '10:30:45+07')).toBe('08:05:00+07');
    expect(fromPickerValue('2024-02-29T08:05:09.000', 'datetime', '')).toBe('2024-02-29 08:05:09');
  });
});

describe('date cell editor', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // The grid turns a double-click into isEditing
  const Harness = ({ type, value, onCommit }: { type: string; value: any; onCommit: (v: any) => void }) => {
    const [editing, setEditing] = useState(false);
    return (
      <DataCell
        rowIndex={0}
        column={col(type)}
        value={value}
        isEditing={editing}
        onStartEdit={() => setEditing(true)}
        onCommit={onCommit}
        onCancel={() => setEditing(false)}
      />
    );
  };
  const doubleClick = async (type: string, value: any, onCommit = vi.fn()) => {
    vi.useFakeTimers();
    render(<Harness type={type} value={value} onCommit={onCommit} />);
    fireEvent.doubleClick(screen.getByTestId('data-cell-0-d'));
    await act(async () => vi.advanceTimersByTime(20));
    return onCommit;
  };
  const input = () => screen.getByTestId('cell-editor-input') as HTMLInputElement;

  it('double-click opens the calendar at the month of the value, the day chosen', async () => {
    await doubleClick('DATETIME', '2024-01-15 10:30:45');
    expect(screen.getByTestId('dt-title')).toHaveTextContent('January 2024');
    expect(screen.getByTestId('dt-day-2024-01-15')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('dt-time-0-10')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('dt-time-1-30')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('dt-time-2-45')).toHaveAttribute('aria-selected', 'true');
  });

  it('a day of a DATE column fills the text box and closes the calendar; Enter saves', async () => {
    const onCommit = await doubleClick('DATE', '2024-01-15');
    fireEvent.click(screen.getByTestId('dt-next-month'));
    expect(screen.getByTestId('dt-title')).toHaveTextContent('February 2024');
    fireEvent.click(screen.getByTestId('dt-day-2024-02-29'));
    expect(input().value).toBe('2024-02-29');
    expect(screen.queryByTestId('dt-picker')).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('2024-02-29');
  });

  it('DATETIME: day and time wheels update the text and keep the calendar open', async () => {
    await doubleClick('DATETIME', '2024-01-15 10:30:45+07');
    fireEvent.click(screen.getByTestId('dt-day-2024-01-20'));
    fireEvent.click(screen.getByTestId('dt-time-0-8'));
    fireEvent.click(screen.getByTestId('dt-time-1-5'));
    fireEvent.click(screen.getByTestId('dt-time-2-0'));
    expect(input().value).toBe('2024-01-20 08:05:00+07');
    expect(screen.getByTestId('dt-picker')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dt-done'));
    expect(screen.queryByTestId('dt-picker')).toBeNull();
  });

  it('a NULL DATETIME gets today when only a time is picked', async () => {
    await doubleClick('DATETIME', null);
    fireEvent.click(screen.getByTestId('dt-time-0-9'));
    expect(input().value).toMatch(/^\d{4}-\d{2}-\d{2} 09:00:00$/);
  });

  it('the month name opens the months of the year; a month goes back to its days', async () => {
    await doubleClick('DATE', '2024-01-15');
    fireEvent.click(screen.getByTestId('dt-title-month'));
    expect(screen.getByTestId('dt-months')).toBeInTheDocument();
    expect(screen.getByTestId('dt-month-1').className).toMatch(/is-selected/);
    fireEvent.click(screen.getByTestId('dt-next'));
    expect(screen.getByTestId('dt-title')).toHaveTextContent('2025');
    fireEvent.click(screen.getByTestId('dt-month-8'));
    expect(screen.getByTestId('dt-title')).toHaveTextContent('August 2025');
    fireEvent.click(screen.getByTestId('dt-day-2025-08-09'));
    expect(input().value).toBe('2025-08-09');
  });

  it('the year opens twelve years; arrows move a decade; a year goes to its months', async () => {
    await doubleClick('DATE', '2024-01-15');
    fireEvent.click(screen.getByTestId('dt-title-year'));
    expect(screen.getByTestId('dt-title')).toHaveTextContent('2020 – 2029');
    expect(screen.getByTestId('dt-year-2024').className).toMatch(/is-selected/);
    expect(screen.getByTestId('dt-year-2019').className).toMatch(/is-outside/);
    fireEvent.click(screen.getByTestId('dt-prev'));
    fireEvent.click(screen.getByTestId('dt-prev'));
    expect(screen.getByTestId('dt-title')).toHaveTextContent('2000 – 2009');
    fireEvent.click(screen.getByTestId('dt-year-2003'));
    expect(screen.getByTestId('dt-months')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dt-month-12'));
    expect(screen.getByTestId('dt-title')).toHaveTextContent('December 2003');
    // nothing is written until a day is picked
    expect(input().value).toBe('2024-01-15');
  });

  it('TIME has the wheels only', async () => {
    await doubleClick('TIME', '10:30:00');
    expect(screen.queryByTestId('dt-title')).toBeNull();
    fireEvent.click(screen.getByTestId('dt-time-1-45'));
    expect(input().value).toBe('10:45:00');
  });

  it('the first Escape closes only the calendar, the second the editor', async () => {
    await doubleClick('DATE', '2024-01-15');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByTestId('dt-picker')).toBeNull();
    expect(input()).toBeInTheDocument();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByTestId('cell-editor-input')).toBeNull();
  });

  it('the calendar button and Alt+Down open it again; typing still works', async () => {
    await doubleClick('DATE', '2024-01-15');
    fireEvent.keyDown(input(), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('cell-editor-picker-btn'));
    expect(screen.getByTestId('dt-picker')).toBeInTheDocument();
    fireEvent.keyDown(input(), { key: 'Escape' });
    fireEvent.keyDown(input(), { key: 'ArrowDown', altKey: true });
    expect(screen.getByTestId('dt-picker')).toBeInTheDocument();
    fireEvent.change(input(), { target: { value: '2023-12-31' } });
    expect(screen.getByTestId('dt-title')).toHaveTextContent('December 2023');
  });

  it('clicks in the calendar do not reach the cell', async () => {
    const onSelect = vi.fn();
    vi.useFakeTimers();
    render(<DataCell rowIndex={0} column={col('DATE')} value="2024-01-15" isEditing onSelectCell={onSelect} />);
    await act(async () => vi.advanceTimersByTime(20));
    fireEvent.keyDown(input(), { key: 'ArrowDown', altKey: true });
    fireEvent.click(screen.getByTestId('dt-day-2024-01-10'));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('clicking away saves what was picked', async () => {
    const onCommit = await doubleClick('DATE', '2024-01-15');
    fireEvent.click(screen.getByTestId('dt-day-2024-01-03'));
    fireEvent.blur(input());
    expect(onCommit).toHaveBeenCalledWith('2024-01-03');
  });

  it('a text column has no calendar', async () => {
    await doubleClick('VARCHAR(20)', 'abc');
    expect(screen.queryByTestId('dt-picker')).toBeNull();
    expect(screen.queryByTestId('cell-editor-picker-btn')).toBeNull();
  });

  it('editing started from the keyboard does not pop the calendar up', () => {
    render(<DataCell rowIndex={0} column={col('DATE')} value="2024-01-15" isEditing />);
    expect(screen.queryByTestId('dt-picker')).toBeNull();
    expect(screen.getByTestId('cell-editor-picker-btn')).toBeInTheDocument();
  });
});
