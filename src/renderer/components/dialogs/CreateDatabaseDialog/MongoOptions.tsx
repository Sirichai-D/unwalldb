import React from 'react';

export interface MongoOptionsProps {
  values: {
    name: string;
    initialCollection: string;
    isCapped: boolean;
    maxSizeBytes: number;
    maxDocuments?: number;
  };
  onChange: (updates: Partial<MongoOptionsProps['values']>) => void;
  validationError?: string | null;
}

export const MongoOptions: React.FC<MongoOptionsProps> = ({
  values,
  onChange,
  validationError,
}) => {
  const formatBytes = (bytes: number) => {
    if (bytes >= 1024 * 1024 * 1024) return `~${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
    if (bytes >= 1024 * 1024) return `~${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `~${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} bytes`;
  };

  return (
    <div className="options-form-group">
      <div className="form-field">
        <label htmlFor="mongo-name">Database Name *</label>
        <input
          id="mongo-name"
          type="text"
          value={values.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="e.g. telemetry_store"
          data-testid="mongo-db-name-input"
          autoFocus
        />
        {validationError && (
          <span className="field-error" data-testid="mongo-validation-error">
            {validationError}
          </span>
        )}
      </div>

      <div className="form-field">
        <label htmlFor="mongo-init-col">Initial Collection Name *</label>
        <input
          id="mongo-init-col"
          type="text"
          value={values.initialCollection}
          onChange={(e) => onChange({ initialCollection: e.target.value })}
          placeholder="e.g. system_logs"
          data-testid="mongo-initial-collection-input"
        />
        <span className="field-hint">
          MongoDB creates databases upon collection creation. Specify the first collection to initialize.
        </span>
      </div>

      <div className="form-field checkbox-field">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={values.isCapped}
            onChange={(e) => onChange({ isCapped: e.target.checked })}
            data-testid="mongo-capped-checkbox"
          />
          Create Capped Collection (Fixed-size circular buffer)
        </label>
      </div>

      {values.isCapped && (
        <div className="form-row">
          <div className="form-field">
            <label htmlFor="mongo-capped-size">
              Max Size ({formatBytes(values.maxSizeBytes || 1048576)}) *
            </label>
            <input
              id="mongo-capped-size"
              type="number"
              value={values.maxSizeBytes}
              onChange={(e) => onChange({ maxSizeBytes: parseInt(e.target.value, 10) || 1048576 })}
              placeholder="1048576"
              data-testid="mongo-capped-size-input"
            />
          </div>

          <div className="form-field">
            <label htmlFor="mongo-capped-max">Max Documents (Optional)</label>
            <input
              id="mongo-capped-max"
              type="number"
              value={values.maxDocuments || ''}
              onChange={(e) =>
                onChange({
                  maxDocuments: e.target.value ? parseInt(e.target.value, 10) : undefined,
                })
              }
              placeholder="10000"
              data-testid="mongo-capped-max-input"
            />
          </div>
        </div>
      )}
    </div>
  );
};
