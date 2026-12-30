/**
 * Reads the binary .xls of Excel 97-2003: a BIFF8 record stream inside an OLE2 compound file.
 * Only cell values are read. Cells come out as the .xlsx reader writes them.
 */

import { excelDateFormats, excelSerialToIso } from './excel-dates';

export interface SheetGrid {
  /** Worksheet names in tab order */
  sheets: string[];
  /** The one that was read */
  sheet: string;
  grid: string[][];
}

/** Index of the wanted sheet; a name the file lacks is an error, never a silent first sheet */
export function pickSheet(sheets: string[], wanted?: string): number {
  if (!wanted) return 0;
  const index = sheets.indexOf(wanted);
  if (index < 0) throw new Error(`Sheet "${wanted}" is not in this file.`);
  return index;
}

export function isCompoundFile(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer.readUInt32LE(0) === 0xe011cfd0 && buffer.readUInt32LE(4) === 0xe11ab1a1;
}

const DAMAGED = 'This .xls file is damaged or incomplete.';
const END_OF_CHAIN = 0xfffffffa; // this and above are markers, not sector numbers

/** The named streams of a compound file */
function readCompoundFile(buffer: Buffer): (name: string) => Buffer | undefined {
  if (buffer.length < 512) throw new Error(DAMAGED);
  const sectorSize = 1 << buffer.readUInt16LE(30);
  const miniSize = 1 << buffer.readUInt16LE(32);
  if ((sectorSize !== 512 && sectorSize !== 4096) || miniSize !== 64) throw new Error(DAMAGED);
  const sector = (n: number): Buffer => {
    const start = (n + 1) * sectorSize;
    if (n >= END_OF_CHAIN || start >= buffer.length) throw new Error(DAMAGED);
    return buffer.subarray(start, start + sectorSize);
  };
  const maxSectors = Math.ceil(buffer.length / sectorSize);

  // The FAT's own sectors: 109 listed in the header, the rest in a chain of DIFAT sectors
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(buffer.readUInt32LE(76 + i * 4));
  let difat = buffer.readUInt32LE(68);
  for (let n = 0; difat < END_OF_CHAIN && n < maxSectors; n++) {
    const block = sector(difat);
    for (let i = 0; i + 4 < block.length; i += 4) fatSectors.push(block.readUInt32LE(i));
    difat = block.readUInt32LE(sectorSize - 4);
  }
  const fat: number[] = [];
  // no file has more FAT sectors than sectors: a looping DIFAT must not inflate the table
  for (const id of fatSectors.slice(0, Math.min(buffer.readUInt32LE(44), maxSectors))) {
    if (id >= END_OF_CHAIN) continue;
    const block = sector(id);
    for (let i = 0; i + 4 <= block.length; i += 4) fat.push(block.readUInt32LE(i));
  }

  const chain = (start: number, table: number[], read: (n: number) => Buffer): Buffer => {
    const parts: Buffer[] = [];
    let total = 0;
    for (let n = start; n < END_OF_CHAIN; n = table[n] ?? END_OF_CHAIN) {
      const part = read(n);
      total += part.length;
      // a loop, or a stream larger than the file that holds it
      if (parts.length > table.length || total > buffer.length) throw new Error(DAMAGED);
      parts.push(part);
    }
    return Buffer.concat(parts);
  };

  const directory = chain(buffer.readUInt32LE(48), fat, sector);
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  for (let at = 0; at + 128 <= directory.length; at += 128) {
    const length = Math.min(64, directory.readUInt16LE(at + 64));
    entries.push({
      name: directory.toString('utf16le', at, at + Math.max(0, length - 2)),
      type: directory[at + 66],
      start: directory.readUInt32LE(at + 116),
      size: directory.readUInt32LE(at + 120),
    });
  }

  return (name) => {
    const entry = entries.find((e) => e.type === 2 && e.name.toLowerCase() === name.toLowerCase());
    if (!entry) return undefined;
    if (entry.size >= buffer.readUInt32LE(56)) return chain(entry.start, fat, sector).subarray(0, entry.size);
    // Small streams live in 64-byte sectors inside the root entry's stream
    const root = entries.find((e) => e.type === 5);
    if (!root) throw new Error(DAMAGED);
    const miniStream = chain(root.start, fat, sector);
    const table = chain(buffer.readUInt32LE(60), fat, sector);
    const miniFat: number[] = [];
    for (let i = 0; i + 4 <= table.length; i += 4) miniFat.push(table.readUInt32LE(i));
    return chain(entry.start, miniFat, (n) => miniStream.subarray(n * miniSize, (n + 1) * miniSize)).subarray(0, entry.size);
  };
}

const BOF = 0x0809;
const EOF = 0x000a;
const CONTINUE = 0x003c;

interface BiffRecord {
  id: number;
  offset: number;
  /** The record's body, followed by those of its CONTINUE records */
  parts: Buffer[];
}

function* records(stream: Buffer, from: number): Generator<BiffRecord> {
  let at = from;
  while (at + 4 <= stream.length) {
    const offset = at;
    const id = stream.readUInt16LE(at);
    const parts: Buffer[] = [];
    do {
      const size = stream.readUInt16LE(at + 2);
      parts.push(stream.subarray(at + 4, at + 4 + size));
      at += 4 + size;
    } while (at + 4 <= stream.length && stream.readUInt16LE(at) === CONTINUE);
    yield { id, offset, parts };
  }
}

/** Reads across a record and its CONTINUE records */
class PartReader {
  private part = 0;
  private at = 0;

  constructor(private readonly parts: Buffer[]) {}

  private current(): Buffer {
    while (this.part < this.parts.length && this.at >= this.parts[this.part].length) {
      this.part++;
      this.at = 0;
    }
    const buffer = this.parts[this.part];
    if (!buffer) throw new Error(DAMAGED);
    return buffer;
  }

  private byte(): number {
    const buffer = this.current();
    return buffer[this.at++];
  }

  u16(): number {
    return this.byte() | (this.byte() << 8);
  }

  u32(): number {
    return this.u16() + this.u16() * 0x10000;
  }

  private skip(count: number): void {
    while (count > 0) {
      const step = Math.min(count, this.current().length - this.at);
      this.at += step;
      count -= step;
    }
  }

  /** `length` characters after an option byte; formatting runs and phonetic text are skipped */
  text(length: number): string {
    let flags = this.byte();
    const runs = flags & 0x08 ? this.u16() : 0;
    const extra = flags & 0x04 ? this.u32() : 0;
    let value = '';
    let left = length;
    while (left > 0) {
      let buffer = this.parts[this.part];
      if (!buffer || this.at >= buffer.length) {
        // Characters cut by a CONTINUE start again with their own option byte
        this.at = 0;
        this.part++;
        flags = this.byte();
        buffer = this.current();
      }
      const width = flags & 0x01 ? 2 : 1;
      const count = Math.min(left, Math.floor((buffer.length - this.at) / width));
      if (count === 0) throw new Error(DAMAGED);
      value += buffer.toString(width === 2 ? 'utf16le' : 'latin1', this.at, this.at + count * width);
      this.at += count * width;
      left -= count;
    }
    this.skip(runs * 4 + extra);
    return value;
  }
}

const ERRORS: Record<number, string> = {
  0x00: '#NULL!',
  0x07: '#DIV/0!',
  0x0f: '#VALUE!',
  0x17: '#REF!',
  0x1d: '#NAME?',
  0x24: '#NUM!',
  0x2a: '#N/A',
};

/** An RK value: 30 bits holding an integer or the top of a double, optionally divided by 100 */
function rkNumber(rk: number): number {
  let value: number;
  if (rk & 2) {
    value = rk >> 2;
  } else {
    const bytes = Buffer.alloc(8);
    bytes.writeInt32LE(rk & ~3, 4);
    value = bytes.readDoubleLE(0);
  }
  return rk & 1 ? value / 100 : value;
}

export function readBiffWorkbook(buffer: Buffer, sheetName?: string): SheetGrid {
  try {
    return readWorkbook(buffer, sheetName);
  } catch (err) {
    // a record cut short is read past its end
    if (err instanceof RangeError) throw new Error(DAMAGED);
    throw err;
  }
}

function readWorkbook(buffer: Buffer, sheetName?: string): SheetGrid {
  const streamOf = readCompoundFile(buffer);
  const book = streamOf('Workbook');
  if (!book) {
    if (streamOf('Book')) {
      throw new Error('This .xls is in the Excel 5.0/95 format. Save it as .xlsx or Excel 97-2003 first.');
    }
    if (streamOf('EncryptedPackage')) {
      throw new Error('This workbook is password-protected. Save a copy without the password first.');
    }
    throw new Error('This file holds no Excel workbook.');
  }

  const sheets: { name: string; offset: number }[] = [];
  const formats: [number, string][] = [];
  const styles: number[] = []; // number format id of each XF
  const strings: string[] = [];
  let date1904 = false;

  for (const { id, offset, parts } of records(book, 0)) {
    const data = parts[0];
    if (offset === 0 && (id !== BOF || data.readUInt16LE(0) !== 0x0600)) {
      throw new Error('This .xls is in a format older than Excel 97. Save it as .xlsx first.');
    }
    if (id === EOF) break;
    if (id === 0x002f) {
      throw new Error('This workbook is password-protected. Save a copy without the password first.');
    }
    if (id === 0x0022) date1904 = data.readUInt16LE(0) === 1;
    else if (id === 0x041e) {
      const reader = new PartReader([data.subarray(2)]);
      formats.push([data.readUInt16LE(0), reader.text(reader.u16())]);
    } else if (id === 0x00e0) styles.push(data.readUInt16LE(2));
    else if (id === 0x0085) {
      // Type 0 is a worksheet; charts and macro sheets hold no rows to import
      if (data[5] === 0) {
        sheets.push({ name: new PartReader([data.subarray(7)]).text(data[6]), offset: data.readUInt32LE(0) });
      }
    } else if (id === 0x00fc) {
      const reader = new PartReader(parts);
      reader.u32();
      for (let left = reader.u32(); left > 0; left--) strings.push(reader.text(reader.u16()));
    }
  }
  if (sheets.length === 0) throw new Error('No worksheet found in this workbook.');

  const names = sheets.map((s) => s.name);
  const chosen = sheets[pickSheet(names, sheetName)];

  const kinds = excelDateFormats(formats);
  const rows = new Map<number, string[]>();
  const put = (row: number, col: number, value: string): void => {
    if (col > 255) throw new Error(DAMAGED); // an .xls sheet ends at column IV
    let cells = rows.get(row);
    if (!cells) rows.set(row, (cells = []));
    while (cells.length <= col) cells.push('');
    cells[col] = value;
  };
  const numeric = (value: number, style: number): string => {
    const kind = kinds.get(styles[style]);
    return kind ? excelSerialToIso(String(value), kind, date1904) : String(value);
  };

  let depth = 0;
  let pending: [number, number] | undefined; // a formula whose text result follows
  for (const { id, parts } of records(book, chosen.offset)) {
    if (id === BOF) depth++;
    else if (id === EOF) {
      if (--depth <= 0) break;
    }
    // An embedded chart is a substream of its own; its records are not cells
    if (depth !== 1) continue;

    const data = parts[0];
    if (id === 0x0207 && pending) {
      const reader = new PartReader(parts);
      put(pending[0], pending[1], reader.text(reader.u16()));
      pending = undefined;
      continue;
    }
    if (data.length < 6) continue;
    const row = data.readUInt16LE(0);
    const col = data.readUInt16LE(2);
    const style = data.readUInt16LE(4);

    switch (id) {
      case 0x00fd: // LABELSST
        put(row, col, strings[data.readUInt32LE(6)] ?? '');
        break;
      case 0x0204: // LABEL
      case 0x00d6: {
        const reader = new PartReader([data.subarray(8), ...parts.slice(1)]);
        put(row, col, reader.text(data.readUInt16LE(6)));
        break;
      }
      case 0x0203: // NUMBER
        put(row, col, numeric(data.readDoubleLE(6), style));
        break;
      case 0x027e: // RK
        put(row, col, numeric(rkNumber(data.readInt32LE(6)), style));
        break;
      case 0x00bd: // MULRK: one style and value per column
        for (let at = 4, c = col; at + 6 <= data.length - 2; at += 6, c++) {
          put(row, c, numeric(rkNumber(data.readInt32LE(at + 2)), data.readUInt16LE(at)));
        }
        break;
      case 0x0205: // BOOLERR
        if (data.length < 8) throw new Error(DAMAGED);
        put(row, col, data[7] ? (ERRORS[data[6]] ?? '#VALUE!') : data[6] ? 'true' : 'false');
        break;
      case 0x0006: // FORMULA: the last computed result
        if (data.readUInt16LE(12) !== 0xffff) put(row, col, numeric(data.readDoubleLE(6), style));
        else if (data[6] === 0) {
          put(row, col, '');
          pending = [row, col];
        } else if (data[6] === 1) put(row, col, data[8] ? 'true' : 'false');
        else if (data[6] === 2) put(row, col, ERRORS[data[8]] ?? '#VALUE!');
        else put(row, col, '');
        break;
      case 0x0201: // BLANK: formatted but empty, as <c/> in .xlsx
        put(row, col, '');
        break;
      case 0x00be: // MULBLANK
        for (let c = col; c <= data.readUInt16LE(data.length - 2); c++) put(row, c, '');
        break;
    }
  }

  const grid = [...rows.keys()].sort((a, b) => a - b).map((row) => rows.get(row)!);
  return { sheets: names, sheet: chosen.name, grid };
}
