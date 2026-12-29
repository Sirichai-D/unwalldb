import React from 'react';

export interface SQLiteOptionsProps {
  values: {
    name: string;
    filePath: string;
    isAttach: boolean;
    alias: string;
    pageSize: number;
    journalMode: 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF';
    synchronous: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';
    autoVacuum?: 'NONE' | 'FULL' | 'INCREMENTAL';
  };
  onChange: (updates: Partial<SQLiteOptionsProps['values']>) => void;
  validationError?: string | null;
}

export const SQLiteOptions: React.FC<SQLiteOptionsProps> = ({
  values,
  onChange,
  validationError,
}) => {
  return (
    <div className="options-form-group">
      <div className="segmented-control">
        <button
          type="button"
          className={`segment-btn ${!values.isAttach ? 'active' : ''}`}
          onClick={() => onChange({ isAttach: false })}
          data-testid="sqlite-mode-new"
        >
          Create New Database File
        </button>
        <button
          type="button"
          className={`segment-btn ${values.isAttach ? 'active' : ''}`}
          onClick={() => onChange({ isAttach: true })}
          data-testid="sqlite-mode-attach"
        >
          Attach Existing Database
        </button>
      </div>

      <div className="form-field">
        <label htmlFor="sqlite-path">Database File Path *</label>
        <div className="input-with-button">
          <input
            id="sqlite-path"
            type="text"
            value={values.filePath}
            onChange={(e) => onChange({ filePath: e.target.value })}
            placeholder={values.isAttach ? 'e.g. C:/data/existing.db' : 'e.g. C:/data/new_database.db'}
            data-testid="sqlite-path-input"
            autoFocus
          />
          <button
            type="button"
            className="browse-btn"
            onClick={() => {
              // placeholder for file dialog trigger
            }}
            data-testid="sqlite-browse-btn"
          >
            Browse...
          </button>
        </div>
        {validationError && (
          <span className="field-error" data-testid="sqlite-validation-error">
            {validationError}
          </span>
        )}
      </div>

      {values.isAttach ? (
        <div className="form-field">
          <label htmlFor="sqlite-alias">Attach Schema Alias *</label>
          <input
            id="sqlite-alias"
            type="text"
            value={values.alias || values.name}
            onChange={(e) => onChange({ alias: e.target.value, name: e.target.value })}
            placeholder="e.g. secondary_db"
            data-testid="sqlite-attach-alias-input"
          />
        </div>
      ) : (
        <>
          <div className="form-field">
            <label htmlFor="sqlite-name">Database Name / Alias *</label>
            <input
              id="sqlite-name"
              type="text"
              value={values.name}
              onChange={(e) => onChange({ name: e.target.value, alias: e.target.value })}
              placeholder="e.g. main_db"
              data-testid="sqlite-attach-alias-input"
            />
          </div>

          <div className="form-row">
            <div className="form-field">
              <label htmlFor="sqlite-page-size">Page Size (Bytes)</label>
              <select
                id="sqlite-page-size"
                value={values.pageSize}
                onChange={(e) => onChange({ pageSize: parseInt(e.target.value, 10) || 4096 })}
                data-testid="sqlite-page-size-select"
              >
                <option value={1024}>1024</option>
                <option value={2048}>2048</option>
                <option value={4096}>4096 (Default)</option>
                <option value={8192}>8192</option>
                <option value={16384}>16384</option>
                <option value={32768}>32768</option>
                <option value={65536}>65536</option>
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="sqlite-journal">Journal Mode</label>
              <select
                id="sqlite-journal"
                value={values.journalMode}
                onChange={(e) => onChange({ journalMode: e.target.value as any })}
                data-testid="sqlite-journal-mode-select"
              >
                <option value="WAL">WAL (Write-Ahead Logging)</option>
                <option value="DELETE">DELETE</option>
                <option value="TRUNCATE">TRUNCATE</option>
                <option value="PERSIST">PERSIST</option>
                <option value="MEMORY">MEMORY</option>
                <option value="OFF">OFF</option>
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="form-field">
              <label htmlFor="sqlite-sync">Synchronous</label>
              <select
                id="sqlite-sync"
                value={values.synchronous}
                onChange={(e) => onChange({ synchronous: e.target.value as any })}
                data-testid="sqlite-synchronous-select"
              >
                <option value="NORMAL">NORMAL (Recommended with WAL)</option>
                <option value="FULL">FULL</option>
                <option value="EXTRA">EXTRA</option>
                <option value="OFF">OFF</option>
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="sqlite-autovac">Auto Vacuum</label>
              <select
                id="sqlite-autovac"
                value={values.autoVacuum || 'NONE'}
                onChange={(e) => onChange({ autoVacuum: e.target.value as any })}
                data-testid="sqlite-auto-vacuum-select"
              >
                <option value="NONE">NONE</option>
                <option value="FULL">FULL</option>
                <option value="INCREMENTAL">INCREMENTAL</option>
              </select>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
