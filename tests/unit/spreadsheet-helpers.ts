import * as fs from 'node:fs';
import * as zlib from 'node:zlib';

export interface ZipMember {
  name: string;
  data: Buffer;
}

/** Minimal ZIP reader (central directory, ZIP64 aware) that checks every CRC and size. */
export function readZip(file: string): ZipMember[] {
  const buf = fs.readFileSync(file);
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error('No end of central directory');
  let count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  if (buf.length >= 42 && buf.readUInt32LE(eocd - 20) === 0x07064b50) {
    const record = Number(buf.readBigUInt64LE(eocd - 20 + 8));
    count = Number(buf.readBigUInt64LE(record + 32));
    pos = Number(buf.readBigUInt64LE(record + 48));
  }
  const members: ZipMember[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Bad central directory entry');
    const crc = buf.readUInt32LE(pos + 16);
    let compressed = buf.readUInt32LE(pos + 20);
    let size = buf.readUInt32LE(pos + 24);
    const nameLength = buf.readUInt16LE(pos + 28);
    const extraLength = buf.readUInt16LE(pos + 30);
    let offset = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLength);
    let extra = pos + 46 + nameLength + 4;
    const wide = () => {
      const value = Number(buf.readBigUInt64LE(extra));
      extra += 8;
      return value;
    };
    if (size === 0xffffffff) size = wide();
    if (compressed === 0xffffffff) compressed = wide();
    if (offset === 0xffffffff) offset = wide();
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const data = zlib.inflateRawSync(buf.subarray(start, start + compressed));
    if (data.length !== size || zlib.crc32(data) !== crc) throw new Error(`Corrupt member ${name}`);
    members.push({ name, data });
    pos += 46 + nameLength + extraLength;
  }
  return members;
}

export function sheetXml(file: string): string {
  return readZip(file).find((m) => m.name === 'xl/worksheets/sheet1.xml')!.data.toString('utf8');
}
