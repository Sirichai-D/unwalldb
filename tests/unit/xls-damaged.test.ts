import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readBiffWorkbook } from '../../src/main/services/wizard/xls-biff-reader';

const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/excel/two-sheets.xls'));

/** The fixture with `change` applied at the first record of this id and size */
const withRecord = (id: number, size: number, change: (copy: Buffer, at: number) => void): Buffer => {
  const copy = Buffer.from(fixture);
  const head = Buffer.from([id & 0xff, id >> 8, size, 0]);
  const at = copy.indexOf(head);
  expect(at).toBeGreaterThan(0);
  change(copy, at);
  return copy;
};

describe('a damaged .xls is refused with a reason', () => {
  const LABELSST = 0x00fd;

  it('refuses a mini sector size other than 64', () => {
    const copy = Buffer.from(fixture);
    copy.writeUInt16LE(20, 32);
    expect(() => readBiffWorkbook(copy)).toThrow('damaged or incomplete');
  });

  it('refuses a cell past column IV instead of filling every column before it', () => {
    const copy = withRecord(LABELSST, 10, (b, at) => b.writeUInt16LE(0xffff, at + 6));
    expect(() => readBiffWorkbook(copy)).toThrow('damaged or incomplete');
  });

  it('refuses a cell record cut short', () => {
    const copy = withRecord(LABELSST, 10, (b, at) => b.writeUInt16LE(6, at + 2));
    expect(() => readBiffWorkbook(copy)).toThrow('damaged or incomplete');
  });
});
