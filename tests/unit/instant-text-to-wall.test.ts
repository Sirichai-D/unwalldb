import { describe, it, expect } from 'vitest';
import { instantTextToWall, type ServerZone } from '../../src/main/services/export/result-exporter';

const bangkok: ServerZone = { offsetMinutes: 420 };
const newYork: ServerZone = { name: 'America/New_York', offsetMinutes: -300 };

describe('instantTextToWall', () => {
  it.each([
    ['2024-01-01T03:00:00Z', '2024-01-01 10:00:00'],
    ['2024-01-01 10:00:00+07', '2024-01-01 10:00:00'],
    ['2024-01-01T10:00:00+0700', '2024-01-01 10:00:00'],
    ['2024-01-01T10:00:00.123+07:00', '2024-01-01 10:00:00.123'],
    ['2024-01-01 10:00:00.120000-05:30', '2024-01-01 22:30:00.120000'],
    ['2024-01-01T03:00Z', '2024-01-01 10:00:00'],
    ['2024-01-01 09:42:04+06:42:04', '2024-01-01 10:00:00'],
    ['2024-01-01T20:00:00Z', '2024-01-02 03:00:00'],
  ])('%s -> %s on a +07:00 server', (value, wall) => {
    expect(instantTextToWall(value, bangkok)).toBe(wall);
  });

  it('follows daylight saving of a named zone', () => {
    expect(instantTextToWall('2024-01-15T12:00:00Z', newYork)).toBe('2024-01-15 07:00:00');
    expect(instantTextToWall('2024-07-15T12:00:00Z', newYork)).toBe('2024-07-15 08:00:00');
  });

  it('keeps years below 100 (0001-01-01 style sentinels) in their own century', () => {
    expect(instantTextToWall('0001-06-01T12:00:00Z', newYork)).toMatch(/^0001-06-01 07:0/);
  });

  it.each([
    '2024-01-01 10:00:00',
    '2024-01-01',
    '10:00:00+07',
    '01/02/2024 10:00:00+07',
    '2024-02-30T10:00:00Z',
    '2024-01-01T25:00:00Z',
    '2024-01-01T10:00:00+25',
    '0000-00-00 00:00:00Z',
    '9999-12-31T23:00:00Z',
    'infinity',
  ])('returns null for %s', (value) => {
    expect(instantTextToWall(value, bangkok)).toBeNull();
  });
});
