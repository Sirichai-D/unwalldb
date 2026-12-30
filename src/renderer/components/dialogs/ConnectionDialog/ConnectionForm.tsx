import type { MissingSecret } from '@shared/types/connection-transfer';
import React, { useState, useEffect } from 'react';
import type {
  ConnectionProfile,
  DatabaseDialect,
  EnvironmentTag,
  ConnectionTestResult,
} from '@shared/types/connection';
import { Eye, EyeOff } from 'lucide-react';
import { parseConnectionUrl } from './connection-uri-parser';
import './ConnectionDialog.css';

export interface ConnectionFormProps {
  initialProfile?: Partial<ConnectionProfile>;
  initialPassword?: string;
  existingProfiles?: ConnectionProfile[];
  onSave: (profile: ConnectionProfile, password?: string) => Promise<void>;
  onSaveAndConnect?: (profile: ConnectionProfile, password?: string) => Promise<void>;
  onTest: (profile: ConnectionProfile, password?: string) => Promise<ConnectionTestResult>;
  onCancel: () => void;
  isSaving?: boolean;
  /** The dialog was opened to ask for these: the only way on is Save & Connect */
  askFor?: MissingSecret[];
}

type TabKey = 'general' | 'ssl' | 'ssh' | 'advanced';

/** A password field with a button to read it. It starts hidden each time it is shown. */
const PasswordInput: React.FC<{
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  testId: string;
}> = ({ id, value, onChange, placeholder, testId }) => {
  const [visible, setVisible] = useState(false);
  const label = visible ? 'Hide password' : 'Show password';
  return (
    <div className="password-input">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        data-testid={testId}
      />
      <button type="button" onClick={() => setVisible((v) => !v)} aria-label={label} title={label}>
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  );
};

export const ConnectionForm: React.FC<ConnectionFormProps> = ({
  initialProfile,
  initialPassword = '',
  existingProfiles = [],
  onSave,
  onSaveAndConnect,
  onTest,
  onCancel,
  isSaving = false,
  askFor,
}) => {
  const [activeTab, setActiveTab] = useState<TabKey>(askFor && !askFor.includes('password') ? 'ssh' : 'general');

  // Form states
  const [id, setId] = useState<string>(initialProfile?.id || '');
  const [name, setName] = useState<string>(initialProfile?.name || 'New Connection');
  const [dialect, setDialect] = useState<DatabaseDialect>(initialProfile?.dialect || 'mysql');
  const [environment, setEnvironment] = useState<EnvironmentTag>(initialProfile?.environment || 'dev');

  const [host, setHost] = useState<string>(
    initialProfile?.host || (dialect === 'sqlite' ? '' : '127.0.0.1')
  );
  const [port, setPort] = useState<number>(
    initialProfile?.port || (dialect === 'mysql' ? 3306 : dialect === 'postgres' ? 5432 : dialect === 'mongodb' ? 27017 : 0)
  );
  const [database, setDatabase] = useState<string>(initialProfile?.database || '');
  const [username, setUsername] = useState<string>(
    initialProfile?.username || (dialect === 'mysql' ? 'root' : dialect === 'postgres' ? 'postgres' : '')
  );
  const [password, setPassword] = useState<string>(initialPassword);
  const [savePassword, setSavePassword] = useState<boolean>(initialProfile?.savePassword ?? true);
  const [filePath, setFilePath] = useState<string>(initialProfile?.filePath || ':memory:');

  // SSL states
  const [sslEnabled, setSslEnabled] = useState<boolean>(initialProfile?.ssl?.enabled || false);
  const [sslCaFile, setSslCaFile] = useState<string>(initialProfile?.ssl?.caFile || '');
  const [sslCertFile, setSslCertFile] = useState<string>(initialProfile?.ssl?.certFile || '');
  const [sslKeyFile, setSslKeyFile] = useState<string>(initialProfile?.ssl?.keyFile || '');
  const [sslRejectUnauthorized, setSslRejectUnauthorized] = useState<boolean>(
    initialProfile?.ssl?.rejectUnauthorized ?? true
  );

  // SSH states
  const [sshEnabled, setSshEnabled] = useState<boolean>(initialProfile?.ssh?.enabled || false);
  const [sshHost, setSshHost] = useState<string>(initialProfile?.ssh?.host || '');
  const [sshPort, setSshPort] = useState<number>(initialProfile?.ssh?.port || 22);
  const [sshUser, setSshUser] = useState<string>(initialProfile?.ssh?.user || '');
  const [sshAuthType, setSshAuthType] = useState<'password' | 'privateKey'>(
    initialProfile?.ssh?.authType || 'password'
  );
  const [sshPassword, setSshPassword] = useState<string>(initialProfile?.ssh?.password || '');
  const [sshKeyPath, setSshKeyPath] = useState<string>(initialProfile?.ssh?.privateKeyPath || '');
  const [sshPassphrase, setSshPassphrase] = useState<string>(initialProfile?.ssh?.passphrase || '');

  // Advanced states
  const [keepaliveIntervalSec, setKeepaliveIntervalSec] = useState<number>(
    initialProfile?.keepaliveIntervalSec ?? 30
  );
  const [connectionTimeoutMs, setConnectionTimeoutMs] = useState<number>(
    initialProfile?.connectionTimeoutMs ?? 10000
  );
  const [readOnly, setReadOnly] = useState<boolean>(Boolean(initialProfile?.readOnly));
  const [queryTimeoutMs, setQueryTimeoutMs] = useState<string>(
    initialProfile?.queryTimeoutMs && initialProfile.queryTimeoutMs > 0
      ? String(initialProfile.queryTimeoutMs)
      : ''
  );

  // Test status state
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [showPasteUrl, setShowPasteUrl] = useState(false);
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteUrlError, setPasteUrlError] = useState<string | null>(null);

  // Sync form fields when initialProfile or initialPassword changes
  useEffect(() => {
    const nextDialect: DatabaseDialect = initialProfile?.dialect || 'mysql';
    setId(initialProfile?.id || '');
    setName(initialProfile?.name || 'New Connection');
    setDialect(nextDialect);
    setEnvironment(initialProfile?.environment || 'dev');
    setHost(initialProfile?.host || (nextDialect === 'sqlite' ? '' : '127.0.0.1'));
    setPort(
      initialProfile?.port ||
        (nextDialect === 'mysql'
          ? 3306
          : nextDialect === 'postgres'
          ? 5432
          : nextDialect === 'mongodb'
          ? 27017
          : 0)
    );
    setDatabase(initialProfile?.database || '');
    setUsername(
      initialProfile?.username ||
        (nextDialect === 'mysql' ? 'root' : nextDialect === 'postgres' ? 'postgres' : '')
    );
    setPassword(initialPassword);
    setSavePassword(initialProfile?.savePassword ?? true);
    setFilePath(initialProfile?.filePath || ':memory:');
    setSslEnabled(initialProfile?.ssl?.enabled || false);
    setSslCaFile(initialProfile?.ssl?.caFile || '');
    setSslCertFile(initialProfile?.ssl?.certFile || '');
    setSslKeyFile(initialProfile?.ssl?.keyFile || '');
    setSslRejectUnauthorized(initialProfile?.ssl?.rejectUnauthorized ?? true);
    setSshEnabled(initialProfile?.ssh?.enabled || false);
    setSshHost(initialProfile?.ssh?.host || '');
    setSshPort(initialProfile?.ssh?.port || 22);
    setSshUser(initialProfile?.ssh?.user || '');
    setSshAuthType(initialProfile?.ssh?.authType || 'password');
    setSshPassword(initialProfile?.ssh?.password || '');
    setSshKeyPath(initialProfile?.ssh?.privateKeyPath || '');
    setSshPassphrase(initialProfile?.ssh?.passphrase || '');
    setKeepaliveIntervalSec(initialProfile?.keepaliveIntervalSec ?? 30);
    setConnectionTimeoutMs(initialProfile?.connectionTimeoutMs ?? 10000);
    setReadOnly(Boolean(initialProfile?.readOnly));
    setQueryTimeoutMs(
      initialProfile?.queryTimeoutMs && initialProfile.queryTimeoutMs > 0
        ? String(initialProfile.queryTimeoutMs)
        : ''
    );
    setTestResult(null);
    setValidationError(null);
  }, [initialProfile, initialPassword]);

  const handleDialectChange = (newDialect: DatabaseDialect) => {
    setDialect(newDialect);
    if (newDialect === 'mysql' && (port === 5432 || port === 27017 || port === 0)) setPort(3306);
    if (newDialect === 'postgres' && (port === 3306 || port === 27017 || port === 0)) setPort(5432);
    if (newDialect === 'mongodb' && (port === 3306 || port === 5432 || port === 0)) setPort(27017);
    // the username a new form starts with is not one of a MongoDB server, and could contradict a URI
    if (newDialect === 'mongodb' && !initialProfile?.username && ['root', 'postgres'].includes(username)) setUsername('');
    if (newDialect === 'sqlite') {
      setHost('');
      setPort(0);
      setUsername('');
      if (!filePath) setFilePath(':memory:');
    } else {
      if (!host) setHost('127.0.0.1');
    }
  };

  const fillFromUrl = () => {
    try {
      const url = parseConnectionUrl(pasteUrl);
      setDialect(url.dialect);
      setHost(url.host);
      setPort(url.port);
      setUsername(url.username);
      setPassword(url.password);
      setDatabase(url.database);
      if (url.ssl) setSslEnabled(true);
      setPasteUrl(''); // it can hold a password
      setPasteUrlError(null);
      setShowPasteUrl(false);
    } catch (err: any) {
      setPasteUrlError(err.message);
    }
  };

  const constructProfile = (): ConnectionProfile => {
    const parsedQueryTimeout = parseInt(queryTimeoutMs, 10);
    const profile: ConnectionProfile = {
      id: id || '',
      name: name || 'Connection',
      dialect,
      environment,
      savePassword,
      keepaliveIntervalSec: keepaliveIntervalSec > 0 ? keepaliveIntervalSec : undefined,
      connectionTimeoutMs: connectionTimeoutMs > 0 ? connectionTimeoutMs : undefined,
      readOnly,
      queryTimeoutMs: Number.isFinite(parsedQueryTimeout) && parsedQueryTimeout > 0 ? parsedQueryTimeout : undefined,
    };

    if (dialect === 'sqlite') {
      profile.filePath = filePath;
      profile.database = filePath;
    } else {
      profile.host = host.trim();
      profile.port =
        Number(port) || (dialect === 'mysql' ? 3306 : dialect === 'postgres' ? 5432 : 27017);
      profile.database = database;
      profile.username = username;
    }

    if (sslEnabled && dialect !== 'sqlite') {
      profile.ssl = {
        enabled: true,
        caFile: sslCaFile || undefined,
        certFile: sslCertFile || undefined,
        keyFile: sslKeyFile || undefined,
        rejectUnauthorized: sslRejectUnauthorized,
      };
    }

    if (sshEnabled && dialect !== 'sqlite') {
      profile.ssh = {
        enabled: true,
        host: sshHost,
        port: sshPort || 22,
        user: sshUser,
        authType: sshAuthType,
        password: sshAuthType === 'password' ? sshPassword : undefined,
        privateKeyPath: sshAuthType === 'privateKey' ? sshKeyPath : undefined,
        passphrase: sshPassphrase || undefined,
      };
    }

    return profile;
  };

  // asked for a password, a blank one is an answer. In a saved connection it means unchanged, and in
  // a duplicate (a profile without an id) not entered yet, so Connect asks for it
  const effectivePassword =
    Boolean(initialProfile) && password === '' && !askFor?.includes('password') ? undefined : password;

  const validateForm = (): string | null => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      return 'Connection Name cannot be empty.';
    }
    const isDuplicate = existingProfiles.some(
      (p) => p.id !== id && p.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (isDuplicate) {
      return `Connection name "${trimmedName}" already exists. Please choose a unique name.`;
    }
    return null;
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const profile = constructProfile();
      const res = await onTest(profile, effectivePassword);
      setTestResult(res);
    } catch (err: any) {
      setTestResult({
        success: false,
        latencyMs: 0,
        error: err.message || 'Connection test failed',
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateForm();
    if (err) {
      setValidationError(err);
      return;
    }
    setValidationError(null);
    const profile = constructProfile();
    await ((askFor && onSaveAndConnect) || onSave)(profile, effectivePassword);
  };

  return (
    <form className="connection-form-root" onSubmit={handleSubmit} data-testid="connection-form">
      {/* Tab Navigation */}
      <nav className="connection-form-tabs" role="tablist">
        <button
          type="button"
          className={`form-tab-btn ${activeTab === 'general' ? 'active' : ''}`}
          onClick={() => setActiveTab('general')}
          data-testid="tab-general"
        >
          General
        </button>
        <button
          type="button"
          className={`form-tab-btn ${activeTab === 'ssl' ? 'active' : ''}`}
          onClick={() => setActiveTab('ssl')}
          data-testid="tab-ssl"
          disabled={dialect === 'sqlite'}
        >
          SSL / TLS
        </button>
        <button
          type="button"
          className={`form-tab-btn ${activeTab === 'ssh' ? 'active' : ''}`}
          onClick={() => setActiveTab('ssh')}
          data-testid="tab-ssh"
          disabled={dialect === 'sqlite'}
        >
          SSH Tunnel
        </button>
        <button
          type="button"
          className={`form-tab-btn ${activeTab === 'advanced' ? 'active' : ''}`}
          onClick={() => setActiveTab('advanced')}
          data-testid="tab-advanced"
        >
          Advanced
        </button>
      </nav>

      <div className="connection-form-body">
        {/* General Tab */}
        {activeTab === 'general' && (
          <div className="tab-pane active" data-testid="pane-general">
            {!showPasteUrl ? (
              <button
                type="button"
                className="conn-paste-url-link"
                onClick={() => setShowPasteUrl(true)}
                data-testid="btn-show-paste-url"
              >
                Have a connection URL?
              </button>
            ) : (
            <div className="form-group">
              <label htmlFor="conn-paste-url">Paste URL (fills in the fields below)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="conn-paste-url"
                  type="text"
                  autoFocus
                  style={{ flex: 1 }}
                  value={pasteUrl}
                  onChange={(e) => setPasteUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault(); // not Save
                    fillFromUrl();
                  }}
                  placeholder="postgres://user:password@host:5432/database"
                  data-testid="input-paste-url"
                />
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={fillFromUrl}
                  disabled={!pasteUrl.trim()}
                  data-testid="btn-paste-url"
                >
                  Fill
                </button>
              </div>
              {pasteUrlError && (
                <div className="test-result-box error" role="alert" data-testid="paste-url-error">
                  {pasteUrlError}
                </div>
              )}
            </div>
            )}

            <div className="form-group">
              <label htmlFor="conn-name">Connection Name</label>
              <input
                id="conn-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Local Development"
                required
                data-testid="input-connection-name"
              />
            </div>

            <div className="form-row">
              <div className="form-group flex-1">
                <label htmlFor="conn-dialect">Database Type</label>
                <select
                  id="conn-dialect"
                  value={dialect}
                  onChange={(e) => handleDialectChange(e.target.value as DatabaseDialect)}
                  data-testid="select-dialect"
                >
                  <option value="mysql">MySQL / MariaDB</option>
                  <option value="postgres">PostgreSQL</option>
                  <option value="sqlite">SQLite</option>
                  <option value="mongodb">MongoDB</option>
                </select>
              </div>

              <div className="form-group flex-1">
                <label htmlFor="conn-env">Environment Tag</label>
                <select
                  id="conn-env"
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value as EnvironmentTag)}
                  data-testid="select-environment"
                >
                  <option value="dev">🟢 Development / Local</option>
                  <option value="staging">🟡 Staging</option>
                  <option value="prod">🔴 Production</option>
                </select>
              </div>
            </div>

            {dialect === 'sqlite' ? (
              <div className="form-group">
                <label htmlFor="conn-sqlite-path">SQLite Database File (or :memory:)</label>
                <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={async () => {
                      const res = await window.unwalldbApi?.dialog?.pickOpenFile?.({
                        title: 'Open Existing SQLite File',
                        filters: [{ name: 'SQLite', extensions: ['db', 'sqlite', 'sqlite3'] }],
                      });
                      if (res && !res.canceled && res.filePath) setFilePath(res.filePath);
                    }}
                    data-testid="btn-sqlite-open-existing"
                  >
                    Open Existing File
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={async () => {
                      const res = await window.unwalldbApi?.dialog?.pickSaveFile?.({
                        title: 'Create New SQLite File',
                        defaultPath: 'database.sqlite',
                        filters: [{ name: 'SQLite', extensions: ['sqlite', 'db'] }],
                      });
                      if (res && !res.canceled && res.filePath) setFilePath(res.filePath);
                    }}
                    data-testid="btn-sqlite-create-new"
                  >
                    Create New File
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setFilePath(':memory:')}
                    data-testid="btn-sqlite-memory"
                  >
                    Temporary In-Memory
                  </button>
                </div>
                <input
                  id="conn-sqlite-path"
                  type="text"
                  value={filePath}
                  onChange={(e) => setFilePath(e.target.value)}
                  placeholder="C:/path/to/database.db or :memory:"
                  required
                  data-testid="input-sqlite-path"
                />
              </div>
            ) : (
              <>
                <div className="form-row">
                  <div className="form-group flex-3">
                    <label htmlFor="conn-host">Host / Server Address</label>
                    <input
                      id="conn-host"
                      type="text"
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      placeholder="localhost or 127.0.0.1"
                      required
                      data-testid="input-host"
                    />
                  </div>
                  <div className="form-group flex-1">
                    <label htmlFor="conn-port">Port</label>
                    <input
                      id="conn-port"
                      type="number"
                      value={port || ''}
                      onChange={(e) => setPort(parseInt(e.target.value, 10) || 0)}
                      required
                      data-testid="input-port"
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="conn-database">Initial Database / Schema</label>
                  <input
                    id="conn-database"
                    type="text"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder={dialect === 'postgres' ? 'postgres' : 'Optional default database'}
                    data-testid="input-database"
                  />
                </div>

                <div className="form-row">
                  <div className="form-group flex-1">
                    <label htmlFor="conn-user">Username</label>
                    <input
                      id="conn-user"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Username"
                      data-testid="input-username"
                    />
                  </div>
                  <div className="form-group flex-1">
                    <label htmlFor="conn-password">Password</label>
                    <PasswordInput
                      id="conn-password"
                      value={password}
                      onChange={setPassword}
                      placeholder="Password"
                      testId="input-password"
                    />
                  </div>
                </div>

                <div className="form-group checkbox-group">
                  <label>
                    <input
                      type="checkbox"
                      checked={savePassword}
                      onChange={(e) => setSavePassword(e.target.checked)}
                      data-testid="checkbox-save-password"
                    />
                    <span>Save password securely using DPAPI / AES-256 encryption</span>
                  </label>
                </div>
              </>
            )}

            <div className="form-group checkbox-group">
              <label>
                <input
                  type="checkbox"
                  checked={readOnly}
                  onChange={(e) => setReadOnly(e.target.checked)}
                  data-testid="conn-readonly-checkbox"
                />
                <span>Read-Only Mode (block write &amp; DDL queries)</span>
              </label>
            </div>

            <div className="form-group">
              <label htmlFor="conn-query-timeout">Query Timeout (ms)</label>
              <input
                id="conn-query-timeout"
                type="number"
                min={0}
                value={queryTimeoutMs}
                onChange={(e) => setQueryTimeoutMs(e.target.value)}
                placeholder="0 (No timeout)"
                data-testid="conn-query-timeout-input"
              />
            </div>
          </div>
        )}

        {/* SSL Tab */}
        {activeTab === 'ssl' && (
          <div className="tab-pane active" data-testid="pane-ssl">
            <div className="form-group checkbox-group">
              <label>
                <input
                  type="checkbox"
                  checked={sslEnabled}
                  onChange={(e) => setSslEnabled(e.target.checked)}
                  data-testid="checkbox-ssl-enable"
                />
                <span>Enable SSL / TLS Certificate Authentication</span>
              </label>
            </div>

            {sslEnabled && (
              <>
                <div className="form-group">
                  <label htmlFor="ssl-ca">CA Root Certificate File (.pem, .crt)</label>
                  <input
                    id="ssl-ca"
                    type="text"
                    value={sslCaFile}
                    onChange={(e) => setSslCaFile(e.target.value)}
                    placeholder="Path to CA certificate"
                    data-testid="input-ssl-ca"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="ssl-cert">Client Certificate File (.crt)</label>
                  <input
                    id="ssl-cert"
                    type="text"
                    value={sslCertFile}
                    onChange={(e) => setSslCertFile(e.target.value)}
                    placeholder="Path to client certificate (mTLS)"
                    data-testid="input-ssl-cert"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="ssl-key">Client Private Key File (.key)</label>
                  <input
                    id="ssl-key"
                    type="text"
                    value={sslKeyFile}
                    onChange={(e) => setSslKeyFile(e.target.value)}
                    placeholder="Path to client private key"
                    data-testid="input-ssl-key"
                  />
                </div>
                <div className="form-group checkbox-group">
                  <label>
                    <input
                      type="checkbox"
                      checked={sslRejectUnauthorized}
                      onChange={(e) => setSslRejectUnauthorized(e.target.checked)}
                      data-testid="checkbox-ssl-reject-unauthorized"
                    />
                    <span>Verify Server Certificate (Reject Unauthorized)</span>
                  </label>
                </div>
              </>
            )}
          </div>
        )}

        {/* SSH Tab */}
        {activeTab === 'ssh' && (
          <div className="tab-pane active" data-testid="pane-ssh">
            <div className="form-group checkbox-group">
              <label>
                <input
                  type="checkbox"
                  checked={sshEnabled}
                  onChange={(e) => setSshEnabled(e.target.checked)}
                  data-testid="checkbox-ssh-enable"
                />
                <span>Enable SSH Port Forwarding Tunnel</span>
              </label>
            </div>

            {sshEnabled && (
              <>
                <div className="form-row">
                  <div className="form-group flex-3">
                    <label htmlFor="ssh-host">SSH Bastion Host</label>
                    <input
                      id="ssh-host"
                      type="text"
                      value={sshHost}
                      onChange={(e) => setSshHost(e.target.value)}
                      placeholder="bastion.example.com"
                      required={sshEnabled}
                      data-testid="input-ssh-host"
                    />
                  </div>
                  <div className="form-group flex-1">
                    <label htmlFor="ssh-port">SSH Port</label>
                    <input
                      id="ssh-port"
                      type="number"
                      value={sshPort}
                      onChange={(e) => setSshPort(parseInt(e.target.value, 10) || 22)}
                      required={sshEnabled}
                      data-testid="input-ssh-port"
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="ssh-user">SSH Username</label>
                  <input
                    id="ssh-user"
                    type="text"
                    value={sshUser}
                    onChange={(e) => setSshUser(e.target.value)}
                    placeholder="SSH login user"
                    required={sshEnabled}
                    data-testid="input-ssh-user"
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="ssh-auth-mode">Authentication Mode</label>
                  <select
                    id="ssh-auth-mode"
                    value={sshAuthType}
                    onChange={(e) => setSshAuthType(e.target.value as 'password' | 'privateKey')}
                    data-testid="select-ssh-auth-type"
                  >
                    <option value="password">Password</option>
                    <option value="privateKey">Private Key (Identity File)</option>
                  </select>
                </div>

                {sshAuthType === 'password' ? (
                  <div className="form-group">
                    <label htmlFor="ssh-password">SSH Password</label>
                    <PasswordInput
                      id="ssh-password"
                      value={sshPassword}
                      onChange={setSshPassword}
                      placeholder="SSH Password"
                      testId="input-ssh-password"
                    />
                  </div>
                ) : (
                  <>
                    <div className="form-group">
                      <label htmlFor="ssh-key">Private Key File Path (.pem, id_rsa)</label>
                      <input
                        id="ssh-key"
                        type="text"
                        value={sshKeyPath}
                        onChange={(e) => setSshKeyPath(e.target.value)}
                        placeholder="Path to private key"
                        required={sshEnabled && sshAuthType === 'privateKey'}
                        data-testid="input-ssh-key-path"
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ssh-passphrase">Passphrase (Optional)</label>
                      <PasswordInput
                        id="ssh-passphrase"
                        value={sshPassphrase}
                        onChange={setSshPassphrase}
                        placeholder="Key passphrase if protected"
                        testId="input-ssh-passphrase"
                      />
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* Advanced Tab */}
        {activeTab === 'advanced' && (
          <div className="tab-pane active" data-testid="pane-advanced">
            <div className="form-group">
              <label htmlFor="adv-keepalive">Keepalive Ping Interval (seconds, 0 to disable)</label>
              <input
                id="adv-keepalive"
                type="number"
                min="0"
                value={keepaliveIntervalSec}
                onChange={(e) => setKeepaliveIntervalSec(parseInt(e.target.value, 10) || 0)}
                data-testid="input-keepalive-interval"
              />
            </div>
            <div className="form-group">
              <label htmlFor="adv-timeout">Connection Timeout (ms)</label>
              <input
                id="adv-timeout"
                type="number"
                min="1000"
                value={connectionTimeoutMs}
                onChange={(e) => setConnectionTimeoutMs(parseInt(e.target.value, 10) || 10000)}
                data-testid="input-connection-timeout"
              />
            </div>
          </div>
        )}

        {/* Validation Error Box */}
        {validationError && (
          <div className="test-result-box error" data-testid="connection-validation-error">
            <span className="result-icon">✕</span>
            <span className="result-text">{validationError}</span>
          </div>
        )}

        {/* Test Result Message Box */}
        {testResult && (
          <div
            className={`test-result-box ${testResult.success ? 'success' : 'error'}`}
            data-testid="test-connection-result"
          >
            {testResult.success ? (
              <>
                <span className="result-icon">✓</span>
                <span className="result-text">
                  Connected successfully! ({testResult.latencyMs} ms) — {testResult.serverVersion}
                </span>
              </>
            ) : (
              <>
                <span className="result-icon">✕</span>
                <span className="result-text">Connection Failed: {testResult.error}</span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Form Action Footer */}
      <footer className="connection-form-footer">
        <button
          type="button"
          className="btn-secondary"
          onClick={handleTestConnection}
          disabled={isTesting || isSaving}
          data-testid="btn-test-connection"
        >
          {isTesting ? 'Testing...' : 'Test Connection'}
        </button>

        <div className="footer-right">
          <button
            type="button"
            className="btn-subtle"
            onClick={onCancel}
            disabled={isSaving}
            data-testid="btn-cancel"
          >
            Cancel
          </button>
          {!askFor && (
            <button
              type="submit"
              className="btn-secondary"
              disabled={isSaving}
              data-testid="btn-save-profile"
            >
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          )}
          {onSaveAndConnect && (
            <button
              type={askFor ? 'submit' : 'button'}
              className="btn-primary"
              disabled={isSaving}
              onClick={askFor ? undefined : () => {
                const err = validateForm();
                if (err) {
                  setValidationError(err);
                  return;
                }
                setValidationError(null);
                void onSaveAndConnect(constructProfile(), effectivePassword);
              }}
              data-testid="btn-save-and-connect"
            >
              {isSaving ? 'Connecting...' : 'Save & Connect'}
            </button>
          )}
        </div>
      </footer>
    </form>
  );
};
