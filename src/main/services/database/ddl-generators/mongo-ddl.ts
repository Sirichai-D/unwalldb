import type { CreateDatabaseOptions, DDLPreviewResult } from '@shared/types/database';

export function validateMongoDatabaseName(name: string): { isValid: boolean; error?: string } {
  if (!name || name.trim() === '') {
    return { isValid: false, error: 'Database name is required.' };
  }
  const trimmed = name.trim();
  const reserved = ['admin', 'config', 'local'];
  if (reserved.includes(trimmed.toLowerCase())) {
    return { isValid: false, error: `'${trimmed}' is a reserved MongoDB database name.` };
  }
  if (/[\s$./\\\0]/.test(trimmed)) {
    return { isValid: false, error: 'Database name cannot contain spaces, dots, slashes, or dollar signs.' };
  }
  return { isValid: true };
}

export function generateMongoCreateDDL(options: CreateDatabaseOptions): DDLPreviewResult {
  const errors: string[] = [];
  const nameValidation = validateMongoDatabaseName(options.name);
  if (!nameValidation.isValid) {
    errors.push(nameValidation.error!);
  }

  const colName = options.initialCollection?.trim() || 'default_collection';
  let isColValid = true;
  if (/[$"\\\r\n\0]/.test(colName) || colName.startsWith('system.')) {
    isColValid = false;
    errors.push(`Invalid collection name: '${colName}'`);
  }

  const capOpts: string[] = [];
  if (options.isCapped) {
    capOpts.push('capped: true');
    if (options.maxSizeBytes !== undefined) capOpts.push(`size: ${options.maxSizeBytes}`);
    if (options.maxDocuments !== undefined) capOpts.push(`max: ${options.maxDocuments}`);
  }

  const optsObj = capOpts.length > 0 ? `, { ${capOpts.join(', ')} }` : '';
  const safeColName = isColValid ? colName.replace(/"/g, '\\"') : 'default_collection';
  const sql = `use ${options.name ? options.name.trim() : ''};\ndb.createCollection("${safeColName}"${optsObj});`;

  return {
    sql,
    dialect: 'mongodb',
    isValid: errors.length === 0,
    validationErrors: errors.length > 0 ? errors : undefined,
  };
}
