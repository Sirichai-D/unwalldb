import type { CreateDatabaseOptions, DDLPreviewResult } from '@shared/types/database';

export function validateSQLiteFilename(filePath: string): { isValid: boolean; error?: string } {
  if (!filePath || filePath.trim() === '') {
    return { isValid: false, error: 'File path is required.' };
  }

  if (filePath === ':memory:') {
    return { isValid: true };
  }

  const baseName = filePath.replace(/^.*[\\/]/, '').replace(/\.[^/.]+$/, '').toUpperCase();
  const reservedNames = [
    'CON', 'PRN', 'AUX', 'NUL',
    'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
    'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
  ];

  if (reservedNames.includes(baseName)) {
    return { isValid: false, error: `Filename matches reserved Windows device name: '${baseName}'` };
  }

  const illegalChars = /[<>:"|?*]/;
  const strippedPath = filePath.replace(/^[a-zA-Z]:[\\/]/, '');
  if (illegalChars.test(strippedPath)) {
    return { isValid: false, error: 'Filename contains characters prohibited on Windows (< > : " | ? *)' };
  }

  return { isValid: true };
}

export function validateSQLiteIdentifier(name: string): { isValid: boolean; error?: string } {
  if (!name || name.trim() === '') {
    return { isValid: false, error: 'Database name is required.' };
  }
  const trimmed = name.trim();
  if (/[;\0\r\n]|--|\/\*|\*\//.test(trimmed)) {
    return { isValid: false, error: 'Database name contains illegal or malicious characters.' };
  }
  if (/"/.test(trimmed)) {
    return { isValid: false, error: 'Database name cannot contain double quotes.' };
  }
  return { isValid: true };
}

export function generateSQLiteCreateDDL(options: CreateDatabaseOptions): DDLPreviewResult {
  const errors: string[] = [];
  if (!options.name || options.name.trim() === '') {
    errors.push('Database name is required.');
  } else {
    const nameVal = validateSQLiteIdentifier(options.name);
    if (!nameVal.isValid) {
      errors.push(nameVal.error!);
    }
  }

  const rawPath = options.filePath || `${options.name || 'database'}.db`;
  if (rawPath !== ':memory:') {
    const fileVal = validateSQLiteFilename(rawPath);
    if (!fileVal.isValid) {
      errors.push(fileVal.error!);
    }
  }

  const normalizedPath = rawPath.replace(/\\/g, '/');
  const escapedPath = normalizedPath.replace(/'/g, "''");
  const escapedName = options.name ? options.name.trim().replace(/"/g, '""') : '';
  const sql = `ATTACH DATABASE '${escapedPath}' AS "${escapedName}";`;

  return {
    sql,
    dialect: 'sqlite',
    isValid: errors.length === 0,
    validationErrors: errors.length > 0 ? errors : undefined,
  };
}

export function generateSQLiteDropDDL(name: string): string {
  const escapedName = name ? name.trim().replace(/"/g, '""') : '';
  return `DETACH DATABASE "${escapedName}";`;
}
