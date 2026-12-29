import type { DatabaseDialect } from './types/connection';

// Binary cell values as the renderer sees them: typed arrays / DataView, or a serialised Buffer

function toBytes(value: unknown): ArrayLike<number> | null {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  const buffer = value as { type?: unknown; data?: unknown } | null | undefined;
  return buffer?.type === 'Buffer' &&
    Array.isArray(buffer.data) &&
    buffer.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)
    ? buffer.data
    : null;
}

export function isBinaryValue(value: unknown): boolean {
  return toBytes(value) !== null;
}

/** Lowercase hex, as export writes it; null when the value is not binary */
export function binaryToHex(value: unknown): string | null {
  const bytes = toBytes(value);
  return bytes && Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** BLOB (all sizes), BINARY, VARBINARY, BYTEA */
export function isBinaryColumnType(type?: string): boolean {
  return /^\s*((tiny|medium|long)?blob|(var)?binary|bytea)\b/i.test(type ?? '');
}

/** SQL literal for a binary value (isBinaryValue must be true) */
export function binarySqlLiteral(value: unknown, dialect: DatabaseDialect): string {
  const hex = binaryToHex(value)!;
  return dialect === 'postgres' ? `'\\x${hex}'::bytea` : `X'${hex}'`;
}
