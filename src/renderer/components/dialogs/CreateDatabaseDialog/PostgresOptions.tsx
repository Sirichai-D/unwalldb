import React from 'react';
import { POSTGRES_ENCODINGS_AND_COLLATIONS } from '@shared/constants/charsets';

export interface PostgresOptionsProps {
  values: {
    name: string;
    owner: string;
    encoding: string;
    template: string;
    tablespace: string;
    lcCollate: string;
    lcCtype: string;
    connectionLimit: number;
    isTemplate?: boolean;
    comment?: string;
  };
  onChange: (updates: Partial<PostgresOptionsProps['values']>) => void;
  validationError?: string | null;
}

export const PostgresOptions: React.FC<PostgresOptionsProps> = ({
  values,
  onChange,
  validationError,
}) => {
  const encodings = Object.keys(POSTGRES_ENCODINGS_AND_COLLATIONS);

  return (
    <div className="options-form-group">
      <div className="form-field">
        <label htmlFor="pg-name">Database Name *</label>
        <input
          id="pg-name"
          type="text"
          value={values.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="e.g. analytics_warehouse"
          data-testid="pg-db-name-input"
          autoFocus
        />
        {validationError && (
          <span className="field-error" data-testid="pg-validation-error">
            {validationError}
          </span>
        )}
      </div>

      <div className="form-field">
        <label htmlFor="pg-owner">Owner</label>
        <input
          id="pg-owner"
          type="text"
          value={values.owner}
          onChange={(e) => onChange({ owner: e.target.value })}
          placeholder="postgres"
          data-testid="pg-owner-input"
        />
      </div>

      <div className="form-field">
        <label htmlFor="pg-encoding">Encoding</label>
        <select
          id="pg-encoding"
          value={values.encoding}
          onChange={(e) => onChange({ encoding: e.target.value })}
          data-testid="pg-encoding-select"
        >
          {encodings.map((enc) => (
            <option key={enc} value={enc}>
              {enc}
            </option>
          ))}
        </select>
      </div>

      <div className="form-row">
        <div className="form-field">
          <label htmlFor="pg-template">Template</label>
          <input
            id="pg-template"
            type="text"
            value={values.template}
            onChange={(e) => onChange({ template: e.target.value })}
            placeholder="template1"
            data-testid="pg-template-input"
          />
        </div>

        <div className="form-field">
          <label htmlFor="pg-tablespace">Tablespace</label>
          <input
            id="pg-tablespace"
            type="text"
            value={values.tablespace}
            onChange={(e) => onChange({ tablespace: e.target.value })}
            placeholder="pg_default"
            data-testid="pg-tablespace-input"
          />
        </div>
      </div>

      <div className="form-row">
        <div className="form-field">
          <label htmlFor="pg-lc-collate">Collation (LC_COLLATE)</label>
          <input
            id="pg-lc-collate"
            type="text"
            value={values.lcCollate}
            onChange={(e) => onChange({ lcCollate: e.target.value })}
            placeholder="C or en_US.utf8"
            data-testid="pg-lc-collate-input"
          />
        </div>

        <div className="form-field">
          <label htmlFor="pg-lc-ctype">Character Set (LC_CTYPE)</label>
          <input
            id="pg-lc-ctype"
            type="text"
            value={values.lcCtype}
            onChange={(e) => onChange({ lcCtype: e.target.value })}
            placeholder="C or en_US.utf8"
            data-testid="pg-lc-ctype-input"
          />
        </div>
      </div>

      <div className="form-field">
        <label htmlFor="pg-conn-limit">Connection Limit (-1 for unlimited)</label>
        <input
          id="pg-conn-limit"
          type="number"
          value={values.connectionLimit}
          onChange={(e) => onChange({ connectionLimit: parseInt(e.target.value, 10) || -1 })}
          data-testid="pg-connection-limit-input"
        />
      </div>

      <div className="form-field checkbox-field">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={!!values.isTemplate}
            onChange={(e) => onChange({ isTemplate: e.target.checked })}
            data-testid="pg-is-template-checkbox"
          />
          Is Template Database (IS_TEMPLATE = true)
        </label>
      </div>
    </div>
  );
};
