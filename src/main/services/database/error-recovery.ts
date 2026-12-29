export interface TranslatedError {
  userMessage: string;
  errorCode: string | number;
  isRecoverable: boolean;
  suggestedAction?: string;
}

export function translateDDLError(err: any, _dialect: string, dbName: string): TranslatedError {
  if (!err) {
    return {
      errorCode: 'UNKNOWN_ERROR',
      userMessage: 'Unknown error occurred',
      isRecoverable: false,
    };
  }

  const errCode = err.code || err.errno;
  const msg = err.message || '';

  // 1. MySQL 1007: ER_DB_CREATE_EXISTS
  if (errCode === 1007 || errCode === 'ER_DB_CREATE_EXISTS' || (msg && msg.toLowerCase().includes('database exists') && !msg.toLowerCase().includes("doesn't exist"))) {
    return {
      errorCode: 1007,
      userMessage: `Database '${dbName}' already exists on MySQL server.`,
      isRecoverable: true,
      suggestedAction: 'Please specify a different database name or verify existing databases in the navigation sidebar.',
    };
  }

  // 2. MySQL 1008: ER_DB_DROP_EXISTS
  if (errCode === 1008 || errCode === 'ER_DB_DROP_EXISTS' || (msg && (msg.toLowerCase().includes("can't drop database") || msg.toLowerCase().includes("database doesn't exist")))) {
    return {
      errorCode: 1008,
      userMessage: `Cannot drop database '${dbName}'; it does not exist on this MySQL server.`,
      isRecoverable: false,
      suggestedAction: 'The database list may be out of date. Refresh the connection catalog.',
    };
  }

  // 3. PostgreSQL 42P04: duplicate_database
  if (errCode === '42P04' || (msg && msg.toLowerCase().includes('already exists') && !msg.toLowerCase().includes('does not exist'))) {
    return {
      errorCode: '42P04',
      userMessage: `Database '${dbName}' already exists in PostgreSQL cluster.`,
      isRecoverable: true,
      suggestedAction: 'PostgreSQL database names must be cluster-wide unique. Select a unique name.',
    };
  }

  // 4. PostgreSQL 55006: object_in_use
  if (errCode === '55006' || (msg && msg.toLowerCase().includes('being accessed by other users'))) {
    return {
      errorCode: '55006',
      userMessage: `Cannot drop database '${dbName}'; it is actively being accessed by other users or active query tabs.`,
      isRecoverable: true,
      suggestedAction: 'Close all open query tabs in UnwallDB connected to this database, or enable the "Force Drop" option.',
    };
  }

  // 5. MongoDB Reserved Names / System Databases
  if (errCode === 'PROTECTED_SYSTEM_DATABASE' || (msg && (msg.toLowerCase().includes('reserved mongodb database') || msg.toLowerCase().includes('protected system database')))) {
    return {
      errorCode: 'PROTECTED_SYSTEM_DATABASE',
      userMessage: `Cannot drop protected system database '${dbName}'.`,
      isRecoverable: false,
      suggestedAction: 'System databases (admin, config, local, etc.) are protected from accidental removal.',
    };
  }

  // Fallback
  return {
    errorCode: errCode || 'UNKNOWN_ERROR',
    userMessage: msg || 'Operation failed',
    isRecoverable: false,
  };
}
