import React, { useEffect } from 'react';
import {
  MYSQL_CHARSETS_AND_COLLATIONS,
  DEFAULT_COLLATIONS,
} from '@shared/constants/charsets';

export interface MySQLOptionsProps {
  values: {
    name: string;
    charset: string;
    collation: string;
    encryption?: boolean;
    comment?: string;
  };
  onChange: (updates: Partial<MySQLOptionsProps['values']>) => void;
  availableCollations?: Record<string, string[]>;
  validationError?: string | null;
}

export const MySQLOptions: React.FC<MySQLOptionsProps> = ({
  values,
  onChange,
  availableCollations = MYSQL_CHARSETS_AND_COLLATIONS,
  validationError,
}) => {
  const charsets = Object.keys(availableCollations);
  const collations = availableCollations[values.charset] || [];

  // Synchronize collation when charset changes if current collation is invalid
  const handleCharsetChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newCharset = e.target.value;
    const defaultCollation =
      DEFAULT_COLLATIONS.mysql?.[newCharset] ||
      (availableCollations[newCharset] && availableCollations[newCharset][0]) ||
      '';
    onChange({ charset: newCharset, collation: defaultCollation });
  };

  useEffect(() => {
    if (collations.length > 0 && !collations.includes(values.collation)) {
      const defaultCollation = DEFAULT_COLLATIONS.mysql?.[values.charset] || collations[0];
      onChange({ collation: defaultCollation });
    }
  }, [values.charset, values.collation, collations, onChange]);

  return (
    <div className="options-form-group">
      <div className="form-field">
        <label htmlFor="mysql-name">Database Name *</label>
        <input
          id="mysql-name"
          type="text"
          value={values.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="e.g. shop_production"
          data-testid="mysql-db-name-input"
          autoFocus
        />
        {validationError && (
          <span className="field-error" data-testid="mysql-validation-error">
            {validationError}
          </span>
        )}
      </div>

      <div className="form-field">
        <label htmlFor="mysql-charset">Character Set</label>
        <select
          id="mysql-charset"
          value={values.charset}
          onChange={handleCharsetChange}
          data-testid="mysql-charset-select"
        >
          {charsets.map((cs) => (
            <option key={cs} value={cs}>
              {cs}
            </option>
          ))}
        </select>
      </div>

      <div className="form-field">
        <label htmlFor="mysql-collation">Collation</label>
        <select
          id="mysql-collation"
          value={values.collation}
          onChange={(e) => onChange({ collation: e.target.value })}
          data-testid="mysql-collation-select"
        >
          {collations.map((col) => (
            <option key={col} value={col}>
              {col}
            </option>
          ))}
        </select>
      </div>

      <div className="form-field checkbox-field">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={!!values.encryption}
            onChange={(e) => onChange({ encryption: e.target.checked })}
            data-testid="mysql-encryption-checkbox"
          />
          Enable Default Table Encryption (ENCRYPTION = 'Y')
        </label>
      </div>

      <div className="form-field">
        <label htmlFor="mysql-comment">Comment (Optional)</label>
        <input
          id="mysql-comment"
          type="text"
          value={values.comment || ''}
          onChange={(e) => onChange({ comment: e.target.value })}
          placeholder="e.g. Production primary database"
          data-testid="mysql-comments-input"
        />
      </div>
    </div>
  );
};
