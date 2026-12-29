import type { CreateDatabaseOptions, DDLPreviewResult } from '@shared/types/database';

export function validatePostgresIdentifier(name: string): { isValid: boolean; error?: string } {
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

export function generatePostgresCreateDDL(options: CreateDatabaseOptions): DDLPreviewResult {
  const errors: string[] = [];
  const nameValidation = validatePostgresIdentifier(options.name);
  if (!nameValidation.isValid) {
    errors.push(nameValidation.error!);
  }

  if (options.connectionLimit !== undefined) {
    if (options.connectionLimit === 0 || (options.connectionLimit < 0 && options.connectionLimit !== -1)) {
      errors.push('Connection limit must be a positive integer or -1 for unlimited');
    } else if (!Number.isInteger(options.connectionLimit)) {
      errors.push('Connection limit must be an integer');
    }
  }

  const clauses: string[] = [];
  if (options.owner) clauses.push(`OWNER = '${options.owner.replace(/'/g, "''")}'`);
  if (options.encoding) clauses.push(`ENCODING = '${options.encoding.replace(/'/g, "''")}'`);

  const formatOptionIdentifier = (id: string): string => {
    const trimmed = id.trim();
    if (/\s/.test(trimmed)) {
      return `"${trimmed.replace(/"/g, '""')}"`;
    }
    return trimmed;
  };

  if (options.template) {
    const templateVal = validatePostgresIdentifier(options.template);
    if (!templateVal.isValid) {
      errors.push(`Template: ${templateVal.error}`);
    } else {
      clauses.push(`TEMPLATE = ${formatOptionIdentifier(options.template)}`);
    }
  }

  if (options.tablespace) {
    const tablespaceVal = validatePostgresIdentifier(options.tablespace);
    if (!tablespaceVal.isValid) {
      errors.push(`Tablespace: ${tablespaceVal.error}`);
    } else {
      clauses.push(`TABLESPACE = ${formatOptionIdentifier(options.tablespace)}`);
    }
  }

  const collate = options.lcCollate || options.collation;
  if (collate) clauses.push(`LC_COLLATE = '${collate.replace(/'/g, "''")}'`);
  const ctype = options.lcCtype || options.ctype;
  if (ctype) clauses.push(`LC_CTYPE = '${ctype.replace(/'/g, "''")}'`);
  if (options.connectionLimit !== undefined && (options.connectionLimit > 0 || options.connectionLimit === -1)) {
    clauses.push(`CONNECTION LIMIT = ${options.connectionLimit}`);
  }

  const withClause = clauses.length > 0 ? ` WITH ${clauses.join(' ')}` : '';
  const sql = `CREATE DATABASE "${options.name ? options.name.trim() : ''}"${withClause};`;

  return {
    sql,
    dialect: 'postgres',
    isValid: errors.length === 0,
    validationErrors: errors.length > 0 ? errors : undefined,
  };
}

export function generatePostgresDropDDL(name: string, force?: boolean): string {
  const escapedName = name ? name.replace(/"/g, '""') : '';
  if (force) {
    return `DROP DATABASE "${escapedName}" WITH (FORCE);`;
  }
  return `DROP DATABASE "${escapedName}";`;
}
