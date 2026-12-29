import { describe, it, expect } from 'vitest';
import { toTargetTemporal } from '../../src/main/services/export/result-exporter';

// Instants read in UTC that go into a DATE column take the date of the target server's wall clock
describe('toTargetTemporal: instant into a DATE column', () => {
  const bangkok = { name: 'Asia/Bangkok', offsetMinutes: 420 };

  it('MySQL TIMESTAMP (read in UTC) late in the UTC day becomes the next day on a +07:00 server', () => {
    expect(
      toTargetTemporal('2024-01-05 20:00:00', { type: 'TIMESTAMP', dialect: 'mysql' }, { type: 'DATE', dialect: 'postgres', zone: bangkok })
    ).toBe('2024-01-06');
  });

  it('PostgreSQL timestamptz with fraction and +00 offset', () => {
    expect(
      toTargetTemporal('2024-01-05 20:00:00.5+00', { type: 'TIMESTAMP WITH TIME ZONE', dialect: 'postgres' }, { type: 'DATE', dialect: 'mysql', zone: bangkok })
    ).toBe('2024-01-06');
  });

  it('a UTC server gives the UTC date without a time part', () => {
    expect(
      toTargetTemporal('2024-01-05 20:00:00', { type: 'TIMESTAMP', dialect: 'mysql' }, { type: 'DATE', dialect: 'mysql', zone: { offsetMinutes: 0 } })
    ).toBe('2024-01-05');
  });

  it('MongoDB dates follow the same rule', () => {
    expect(
      toTargetTemporal(new Date('2024-01-05T20:00:00Z'), { type: 'DATETIME', dialect: 'mongodb' }, { type: 'DATE', dialect: 'mysql', zone: bangkok })
    ).toBe('2024-01-06');
  });

  it('wall-clock sources are not shifted', () => {
    expect(
      toTargetTemporal('2024-01-05 20:00:00', { type: 'DATETIME', dialect: 'mysql' }, { type: 'DATE', dialect: 'postgres', zone: bangkok })
    ).toBe('2024-01-05 20:00:00');
  });
});
