import type { CreateDatabaseOptions, DDLPreviewResult } from '@shared/types/database';
import { DIALECT_CHARSET_COLLATIONS } from '@shared/constants/charsets';

export function validateMySQLIdentifier(name: string): { isValid: boolean; error?: string } {
  if (!name || name.trim() === '') {
    return { isValid: false, error: 'Database name is required.' };
  }
  const trimmed = name.trim();
  if (/[;\0\r\n]|--|\/\*|\*\//.test(trimmed)) {
    return {
      isValid: false,
      error: 'Database name contains illegal or malicious characters (SQL injection protection).',
    };
  }
  if (/`/.test(trimmed)) {
    return { isValid: false, error: 'Database name cannot contain backticks.' };
  }
  return { isValid: true };
}

export function generateMySQLCreateDDL(options: CreateDatabaseOptions): DDLPreviewResult {
  const errors: string[] = [];
  const nameValidation = validateMySQLIdentifier(options.name);
  if (!nameValidation.isValid) {
    errors.push(nameValidation.error!);
  }

  // Validate charset & collation compatibility if provided
  let isCharsetValid = true;
  if (options.charset) {
    const allowed = DIALECT_CHARSET_COLLATIONS.mysql[options.charset];
    if (!allowed) {
      isCharsetValid = false;
      errors.push(`Unknown charset: '${options.charset}'.`);
    } else if (options.collation && !allowed.includes(options.collation)) {
      errors.push(`Collation '${options.collation}' is not valid for charset '${options.charset}'.`);
    }
  } else if (options.collation) {
    const allCollations = Object.values(DIALECT_CHARSET_COLLATIONS.mysql).flat();
    if (!allCollations.includes(options.collation)) {
      errors.push(`Unknown collation: '${options.collation}'.`);
    }
  }

  const parts = [`CREATE DATABASE \`${options.name ? options.name.trim().replace(/`/g, '``') : ''}\``];
  if (options.charset && isCharsetValid) {
    parts.push(`CHARACTER SET ${options.charset}`);
  }
  if (options.collation && errors.length === 0) {
    parts.push(`COLLATE ${options.collation}`);
  }
  if (options.encryption !== undefined) {
    const encVal = options.encryption === true || options.encryption === 'Y' ? 'Y' : 'N';
    parts.push(`ENCRYPTION = '${encVal}'`);
  }
  if (options.comment) {
    const sanitizedComment = options.comment.replace(/'/g, "''");
    parts.push(`COMMENT = '${sanitizedComment}'`);
  }

  const sql = `${parts.join(' ')};`;

  return {
    sql,
    dialect: 'mysql',
    isValid: errors.length === 0,
    validationErrors: errors.length > 0 ? errors : undefined,
  };
}

export function generateMySQLDropDDL(name: string): string {
  const escapedName = name ? name.replace(/`/g, '``') : '';
  return `DROP DATABASE \`${escapedName}\`;`;
}
