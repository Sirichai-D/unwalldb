import React, { useState, useEffect, useMemo, useCallback } from 'react';
import type {
  DatabaseDialect,
  CreateDatabaseOptions,
  DDLPreviewResult,
  ExecutionResult,
} from '@shared/types/database';
import type { EnvironmentType } from '@shared/types/workspace';
import { generateMySQLCreateDDL } from '../../../../main/services/database/ddl-generators/mysql-ddl';
import { generatePostgresCreateDDL } from '../../../../main/services/database/ddl-generators/postgres-ddl';
import { generateSQLiteCreateDDL } from '../../../../main/services/database/ddl-generators/sqlite-ddl';
import { generateMongoCreateDDL } from '../../../../main/services/database/ddl-generators/mongo-ddl';
import { MySQLOptions } from './MySQLOptions';
import { PostgresOptions } from './PostgresOptions';
import { SQLiteOptions } from './SQLiteOptions';
import { MongoOptions } from './MongoOptions';
import { DDLPreviewPane } from './DDLPreviewPane';
import './CreateDatabaseDialog.css';

export interface CreateDatabaseDialogProps {
  isOpen: boolean;
  onClose: () => void;
  sessionId?: string;
  defaultDialect?: DatabaseDialect;
  connectionName?: string;
  environment?: EnvironmentType | 'development' | 'production' | 'staging';
  onSuccess?: (dbName: string, result: ExecutionResult) => void;
}

export const CreateDatabaseDialog: React.FC<CreateDatabaseDialogProps> = ({
  isOpen,
  onClose,
  sessionId,
  defaultDialect = 'mysql',
  connectionName,
  environment = 'dev',
  onSuccess,
}) => {
  const [dialect, setDialect] = useState<DatabaseDialect>(defaultDialect);

  // Common Form State
  const [formState, setFormState] = useState<CreateDatabaseOptions & { isAttach?: boolean; alias?: string; autoVacuum?: 'NONE' | 'FULL' | 'INCREMENTAL' }>({
    name: '',
    charset: 'utf8mb4',
    collation: 'utf8mb4_0900_ai_ci',
    owner: 'postgres',
    encoding: 'UTF8',
    template: 'template1',
    tablespace: 'pg_default',
    lcCollate: 'C',
    lcCtype: 'C',
    connectionLimit: -1,
    filePath: '',
    pageSize: 4096,
    journalMode: 'DELETE',
    synchronous: 'NORMAL',
    autoVacuum: 'NONE',
    initialCollection: 'initial_collection',
    isCapped: false,
    maxSizeBytes: 1048576,
    maxDocuments: 1000,
    isAttach: false,
    alias: '',
  });

  const [isExecuting, setIsExecuting] = useState(false);
  const [executionError, setExecutionError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultDialect) {
      setDialect(defaultDialect);
    }
  }, [defaultDialect]);

  // Synchronous client-side pure DDL preview
  const clientPreview: DDLPreviewResult = useMemo(() => {
    switch (dialect) {
      case 'mysql':
        return generateMySQLCreateDDL(formState);
      case 'postgres':
        return generatePostgresCreateDDL(formState);
      case 'sqlite':
        return generateSQLiteCreateDDL(formState);
      case 'mongodb':
        return generateMongoCreateDDL(formState);
      default:
        return {
          sql: '',
          dialect,
          isValid: false,
          validationErrors: [`Unsupported dialect: ${dialect}`],
        };
    }
  }, [dialect, formState]);

  const [backendPreview, setBackendPreview] = useState<DDLPreviewResult | null>(null);

  // Optional debounced backend preview query if API is available
  useEffect(() => {
    if (!window.unwalldbApi?.database?.generateCreateDDL) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await window.unwalldbApi.database.generateCreateDDL(dialect, formState);
        if (!cancelled) {
          setBackendPreview(res);
        }
      } catch {
        // Safe fallback to clientPreview
      }
    }, 80);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dialect, formState]);

  const effectivePreview = backendPreview || clientPreview;

  const handleUpdate = useCallback(
    (updates: Partial<typeof formState>) => {
      setFormState((prev) => ({ ...prev, ...updates }));
      setExecutionError(null);
    },
    []
  );

  // Escape key dismissal handling
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExecuting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isExecuting, onClose]);

  // Form state isolation across open/close cycles
  useEffect(() => {
    if (isOpen) {
      setFormState({
        name: '',
        charset: 'utf8mb4',
        collation: 'utf8mb4_0900_ai_ci',
        owner: 'postgres',
        encoding: 'UTF8',
        template: 'template1',
        tablespace: 'pg_default',
        lcCollate: 'C',
        lcCtype: 'C',
        connectionLimit: -1,
        filePath: '',
        pageSize: 4096,
        journalMode: 'DELETE',
        synchronous: 'NORMAL',
        autoVacuum: 'NONE',
        initialCollection: 'initial_collection',
        isCapped: false,
        maxSizeBytes: 1048576,
        maxDocuments: 1000,
        isAttach: false,
        alias: '',
      });
      setExecutionError(null);
      if (defaultDialect) {
        setDialect(defaultDialect);
      }
    }
  }, [isOpen, defaultDialect]);

  if (!isOpen) return null;

  const handleExecute = async () => {
    if (!effectivePreview.isValid || !formState.name.trim()) return;

    setIsExecuting(true);
    setExecutionError(null);

    try {
      if (window.unwalldbApi?.database) {
        let result: ExecutionResult;
        if (dialect === 'sqlite' && formState.isAttach && formState.filePath) {
          result = await window.unwalldbApi.database.attachDatabase(
            sessionId || '',
            formState.filePath,
            formState.alias || formState.name
          );
        } else {
          result = await window.unwalldbApi.database.createDatabase(
            sessionId || '',
            formState
          );
        }

        if (result.success) {
          onSuccess?.(formState.name, result);
          onClose();
        } else {
          setExecutionError(result.error || 'Failed to create database');
        }
      } else {
        setExecutionError('Database API bridge is not available in this environment.');
      }
    } catch (err: any) {
      setExecutionError(err.message || 'Unexpected execution failure');
    } finally {
      setIsExecuting(false);
    }
  };

  const validationError = effectivePreview.validationErrors?.[0] || null;

  return (
    <div
      className="create-db-overlay"
      data-testid="create-db-dialog-overlay"
    >
      <div
        className="create-db-dialog"
        role="dialog"
        aria-modal="true"
        data-testid="create-db-dialog"
      >
        <header className="create-db-header">
          <div className="create-db-title-group">
            <h3 className="create-db-title" data-testid="create-db-dialog-title">
              Create Database {connectionName ? `— ${connectionName}` : ''}
            </h3>
            {environment && (
              <span className={`create-db-env-tag ${environment}`}>
                {environment}
              </span>
            )}
          </div>
          <button
            type="button"
            className="dialog-close-btn"
            onClick={onClose}
            disabled={isExecuting}
            aria-label="Close dialog"
            data-testid="create-db-close-btn"
          >
            ✕
          </button>
        </header>

        <div className="create-db-body">
          <div className="create-db-form-column" data-testid="create-db-form-container">
            <div className="dialect-selector-group">
              <label htmlFor="create-db-dialect">Engine Dialect</label>
              <select
                id="create-db-dialect"
                value={dialect}
                onChange={(e) => setDialect(e.target.value as DatabaseDialect)}
                data-testid="create-db-dialect-select"
              >
                <option value="mysql">MySQL / MariaDB</option>
                <option value="postgres">PostgreSQL</option>
                <option value="sqlite">SQLite</option>
                <option value="mongodb">MongoDB</option>
              </select>
            </div>

            {dialect === 'mysql' && (
              <MySQLOptions
                values={{
                  name: formState.name,
                  charset: formState.charset || 'utf8mb4',
                  collation: formState.collation || 'utf8mb4_0900_ai_ci',
                  encryption: formState.encryption === true || formState.encryption === 'Y',
                  comment: formState.comment,
                }}
                onChange={handleUpdate}
                validationError={validationError}
              />
            )}

            {dialect === 'postgres' && (
              <PostgresOptions
                values={{
                  name: formState.name,
                  owner: formState.owner || 'postgres',
                  encoding: formState.encoding || 'UTF8',
                  template: formState.template || 'template1',
                  tablespace: formState.tablespace || 'pg_default',
                  lcCollate: formState.lcCollate || formState.collation || 'C',
                  lcCtype: formState.lcCtype || 'C',
                  connectionLimit: formState.connectionLimit ?? -1,
                  comment: formState.comment,
                }}
                onChange={handleUpdate}
                validationError={validationError}
              />
            )}

            {dialect === 'sqlite' && (
              <SQLiteOptions
                values={{
                  name: formState.name,
                  filePath: formState.filePath || '',
                  isAttach: !!formState.isAttach,
                  alias: formState.alias || formState.name,
                  pageSize: formState.pageSize || 4096,
                  journalMode: formState.journalMode || 'DELETE',
                  synchronous: formState.synchronous || 'NORMAL',
                  autoVacuum: formState.autoVacuum || 'NONE',
                }}
                onChange={handleUpdate}
                validationError={validationError}
              />
            )}

            {dialect === 'mongodb' && (
              <MongoOptions
                values={{
                  name: formState.name,
                  initialCollection: formState.initialCollection || 'default_collection',
                  isCapped: !!formState.isCapped,
                  maxSizeBytes: formState.maxSizeBytes || 1048576,
                  maxDocuments: formState.maxDocuments,
                }}
                onChange={handleUpdate}
                validationError={validationError}
              />
            )}
          </div>

          <div className="create-db-preview-column">
            <DDLPreviewPane
              sql={effectivePreview.sql}
              dialect={dialect}
              isValid={effectivePreview.isValid}
              validationErrors={effectivePreview.validationErrors}
              databaseName={formState.name}
            />
          </div>
        </div>

        <footer className="create-db-footer">
          {executionError && (
            <div className="create-db-error-alert" data-testid="create-db-execution-error">
              {executionError}
            </div>
          )}

          <div className="create-db-footer-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={onClose}
              data-testid="create-db-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={!effectivePreview.isValid || !formState.name.trim() || isExecuting}
              onClick={handleExecute}
              data-testid="create-db-execute-btn"
            >
              {isExecuting ? 'Creating...' : 'Create Database'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
