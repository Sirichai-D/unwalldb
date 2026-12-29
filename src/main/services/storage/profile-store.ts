import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { app, safeStorage } from 'electron';
import type { ConnectionProfile } from '@shared/types/connection';
import type { DuplicateAction, ImportResult, PortableConnection } from '@shared/types/connection-transfer';
import { splitMongoCredentials, type MongoCredentials } from '@shared/mongo-uri';

export interface ProfileStoreOptions {
  storageDir?: string;
  fallbackKey?: Buffer;
}

let vitestDirReset = false;

// Kept in the vault like the DB password, under "<profileId>:ssh.<field>"
const SSH_SECRETS = ['password', 'passphrase', 'privateKey'] as const;
const sshKey = (id: string, field: (typeof SSH_SECRETS)[number]) => `${id}:ssh.${field}`;

/** The credentials inside a MongoDB profile's host. Throws when they cannot be read, or are another user's. */
function uriCredentials(profile: ConnectionProfile): MongoCredentials | undefined {
  const uri = profile.dialect === 'mongodb' && profile.host ? splitMongoCredentials(profile.host) : undefined;
  if (uri && profile.username && profile.username !== uri.username) {
    throw new Error(`The Username field says "${profile.username}" but the MongoDB host says "${uri.username}". Clear one of them.`);
  }
  return uri;
}

/**
 * The password to keep, as the driver chose before: with a username of its own the profile's password
 * goes before the URI's, without one the URI's is used. A blank one is none.
 */
function choosePassword(uri: MongoCredentials, username?: string, own?: string): string {
  return (username && own) || uri.password;
}

function holdsUriPassword(profile: ConnectionProfile): boolean {
  try {
    return uriCredentials(profile) !== undefined;
  } catch {
    return true;
  }
}

export class ProfileStore {
  private readonly storageDir: string;
  private readonly profilesFilePath: string;
  private readonly vaultFilePath: string;
  private readonly fallbackKey: Buffer;

  // In-memory cache for profiles
  private profiles: Map<string, ConnectionProfile> = new Map();
  // Encrypted persistent passwords: profileId -> encrypted base64 payload
  private encryptedVault: Map<string, string> = new Map();
  // Transient passwords for savePassword = false
  private transientPasswords: Map<string, string> = new Map();
  // Set when a file exists but cannot be used; saving would overwrite it, so saving is refused
  private loadError?: string;
  // SSH secrets an older version left readable in profiles.json; encrypted on the next write
  private plaintextSsh: Map<string, string> = new Map();

  constructor(options: ProfileStoreOptions = {}) {
    if (options.storageDir) {
      this.storageDir = options.storageDir;
    } else if (process.env.VITEST || process.env.NODE_ENV === 'test') {
      this.storageDir = path.join(os.tmpdir(), `craftdb-vitest-profiles-${process.pid}`);
      // PIDs get reused across test runs: drop a stale folder left by an earlier process once per module load
      if (!vitestDirReset) {
        fs.rmSync(this.storageDir, { recursive: true, force: true });
        vitestDirReset = true;
      }
    } else {
      const legacyDir = path.join(os.homedir(), '.craftdb');
      try {
        const userDataDir = app?.getPath ? app.getPath('userData') : undefined;
        if (userDataDir) {
          this.storageDir = userDataDir;
          // Preserve existing profiles/vault from ~/.craftdb if userDataDir doesn't have profiles.json yet.
          // Installed app only: a run from source must not pull them into its own data
          const userDataProfiles = path.join(userDataDir, 'profiles.json');
          const legacyProfiles = path.join(legacyDir, 'profiles.json');
          if (app.isPackaged && !fs.existsSync(userDataProfiles) && fs.existsSync(legacyProfiles)) {
            fs.mkdirSync(userDataDir, { recursive: true });
            fs.copyFileSync(legacyProfiles, userDataProfiles);
            const legacyVault = path.join(legacyDir, 'vault.enc');
            const userDataVault = path.join(userDataDir, 'vault.enc');
            if (fs.existsSync(legacyVault) && !fs.existsSync(userDataVault)) {
              fs.copyFileSync(legacyVault, userDataVault);
            }
          }
        } else {
          this.storageDir = legacyDir;
        }
      } catch {
        this.storageDir = legacyDir;
      }
    }

    this.profilesFilePath = path.join(this.storageDir, 'profiles.json');
    this.vaultFilePath = path.join(this.storageDir, 'vault.enc');

    // Deterministic machine-derived key for AES-256 fallback
    if (options.fallbackKey) {
      this.fallbackKey = options.fallbackKey;
    } else {
      const machineId = `${os.hostname()}-${os.platform()}-${os.arch()}-craftdb-salt`;
      this.fallbackKey = crypto.createHash('sha256').update(machineId).digest();
    }

    this.initStorage();
  }

  private initStorage(): void {
    if (!fs.existsSync(this.storageDir)) {
      try {
        fs.mkdirSync(this.storageDir, { recursive: true });
      } catch {}
    }

    this.loadProfiles();
    this.loadVault();
  }

  private loadProfiles(): void {
    const list = this.readJson(this.profilesFilePath, (data) =>
      Array.isArray(data) && data.every((p) => typeof p?.id === 'string')
    ) as ConnectionProfile[] | undefined;
    for (const p of list ?? []) {
      // Invariant: raw password MUST be stripped
      delete (p as any).password;
      for (const field of SSH_SECRETS) {
        const value = p.ssh?.[field];
        if (value === undefined) continue;
        if (value !== '') this.plaintextSsh.set(sshKey(p.id, field), String(value));
        delete p.ssh![field];
      }
      this.profiles.set(p.id, p);
    }
  }

  private loadVault(): void {
    const data = this.readJson(
      this.vaultFilePath,
      (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
    ) as Record<string, string> | undefined;
    if (data) this.encryptedVault = new Map(Object.entries(data));
  }

  /** Undefined when the file does not exist, or cannot be used (which sets loadError). */
  private readJson(filePath: string, isValid: (data: any) => boolean): unknown {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!isValid(data)) throw new Error('unexpected content');
      return data;
    } catch (err: any) {
      if (err?.code === 'ENOENT') return undefined;
      console.error(`[ProfileStore] Error reading ${filePath}:`, err);
      this.loadError ??= `${filePath} is damaged or cannot be read, so saved connections are not changed. Restore it from ${filePath}.bak (if it exists) and restart.`;
      return undefined;
    }
  }

  public getLoadError(): string | undefined {
    return this.loadError;
  }

  private assertWritable(): void {
    if (this.loadError) throw new Error(this.loadError);
  }

  /**
   * Replaces the file in one step, keeping the previous one as .bak. With `backup`, that is written
   * as the .bak instead, for a previous file that must not be copied.
   */
  private writeFileSafely(filePath: string, content: string, backup?: string): void {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flush: true });
    if (backup !== undefined) fs.writeFileSync(`${filePath}.bak`, backup, 'utf8');
    else if (fs.existsSync(filePath)) fs.copyFileSync(filePath, `${filePath}.bak`);
    fs.renameSync(tmp, filePath);
  }

  private saveProfilesToDisk(profiles: Map<string, ConnectionProfile>): void {
    const list = Array.from(profiles.values()).map((p) => {
      const clean = { ...p };
      delete (clean as any).password;
      return clean;
    });
    const content = JSON.stringify(list, null, 2);
    const readable = this.plaintextSsh.size > 0 || [...this.profiles.values()].some(holdsUriPassword);
    this.writeFileSafely(this.profilesFilePath, content, readable ? content : undefined);
    this.profiles = profiles;
    this.plaintextSsh.clear();
  }

  private saveVaultToDisk(vault: Map<string, string>): void {
    const content = JSON.stringify(Object.fromEntries(vault), null, 2);
    // a removed secret must not live on in the .bak
    const removed = [...this.encryptedVault.keys()].some((key) => !vault.has(key));
    this.writeFileSafely(this.vaultFilePath, content, removed ? content : undefined);
    this.encryptedVault = vault;
  }

  /**
   * Writes the vault (first, so no profile is on disk without its secret) and then the profiles,
   * moving any old plaintext SSH secret into the vault, or to memory when it is not to be saved.
   */
  private persist(
    profiles: Map<string, ConnectionProfile>,
    vault: Map<string, string>,
    transient: Map<string, string>,
    plaintext: Map<string, string> = this.plaintextSsh
  ): void {
    for (const [key, value] of plaintext) {
      const profile = profiles.get(key.slice(0, key.lastIndexOf(':')));
      if (!profile) continue;
      if (profile.savePassword === false) {
        transient.set(key, value);
        vault.delete(key);
      } else {
        vault.set(key, this.encrypt(value));
      }
    }
    const vaultChanged =
      vault.size !== this.encryptedVault.size ||
      [...vault].some(([key, value]) => this.encryptedVault.get(key) !== value);
    if (vaultChanged) this.saveVaultToDisk(vault);
    this.saveProfilesToDisk(profiles);
    this.transientPasswords = transient;
  }

  /** Encrypts secrets an older version left in profiles.json. Writes nothing if there are none. */
  public migrate(): void {
    if (this.loadError) return;
    const profiles = new Map(this.profiles);
    const vault = new Map(this.encryptedVault);
    const transient = new Map(this.transientPasswords);
    const moved = this.moveUriPasswords(profiles, vault, transient);
    if (moved || this.plaintextSsh.size > 0) this.persist(profiles, vault, transient);
  }

  /** Passwords in MongoDB hosts, to where the DB password is kept. One it cannot move stays, with a warning. */
  private moveUriPasswords(
    profiles: Map<string, ConnectionProfile>,
    vault: Map<string, string>,
    transient: Map<string, string>
  ): boolean {
    let moved = false;
    for (const [id, profile] of profiles) {
      try {
        const uri = uriCredentials(profile);
        if (!uri) continue;
        let stored: string | undefined;
        try {
          stored = this.readSecret(id);
        } catch {
          // cannot be decrypted: none
        }
        const password = choosePassword(uri, profile.username, stored);
        if (profile.savePassword === false) {
          transient.set(id, password);
          vault.delete(id);
        } else {
          vault.set(id, this.encrypt(password));
        }
        profiles.set(id, { ...profile, host: uri.host, username: uri.username });
        moved = true;
      } catch (err: any) {
        console.warn(`[ProfileStore] The password in the host of "${profile.name}" was not moved to the vault: ${err.message}`);
      }
    }
    return moved;
  }

  /** The secret stored under a vault key (a profile ID for its DB password) */
  private readSecret(key: string): string | undefined {
    const known = this.transientPasswords.get(key) ?? this.plaintextSsh.get(key);
    if (known !== undefined) return known;

    const encrypted = this.encryptedVault.get(key);
    if (!encrypted) return undefined;

    try {
      return this.decrypt(encrypted);
    } catch (err) {
      console.error(`[ProfileStore] Error decrypting password for ${key}:`, err);
      throw new Error("Saved password can't be decrypted, re-enter it");
    }
  }

  /** The profile with its saved SSH secrets filled in where it has none. Main process only. */
  public withSshSecrets(profile: ConnectionProfile): ConnectionProfile {
    if (!profile.ssh) return profile;
    const ssh = { ...profile.ssh };
    for (const field of SSH_SECRETS) {
      if (ssh[field]) continue;
      const value = this.readSecret(sshKey(profile.id, field));
      if (value !== undefined) ssh[field] = value;
    }
    return { ...profile, ssh };
  }

  private encrypt(text: string): string {
    // 1. Try Electron safeStorage if available
    try {
      if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(text);
        return `dpapi:${encrypted.toString('base64')}`;
      }
    } catch {}

    // 2. Fallback to AES-256-GCM
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.fallbackKey, iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const payload = Buffer.concat([iv, authTag, encrypted]);
    return `aes-gcm:${payload.toString('base64')}`;
  }

  private decrypt(ciphertext: string): string {
    if (ciphertext.startsWith('dpapi:')) {
      const base64Data = ciphertext.slice(6);
      const buffer = Buffer.from(base64Data, 'base64');
      if (safeStorage && safeStorage.decryptString) {
        return safeStorage.decryptString(buffer);
      }
      throw new Error('DPAPI decryption requested but safeStorage is unavailable');
    }

    if (ciphertext.startsWith('aes-gcm:')) {
      const base64Data = ciphertext.slice(8);
      const payload = Buffer.from(base64Data, 'base64');
      const iv = payload.subarray(0, 12);
      const authTag = payload.subarray(12, 28);
      const encrypted = payload.subarray(28);

      const decipher = crypto.createDecipheriv('aes-256-gcm', this.fallbackKey, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      return decrypted.toString('utf8');
    }

    // Direct string or unknown format
    return ciphertext;
  }

  public async listProfiles(): Promise<ConnectionProfile[]> {
    return Array.from(this.profiles.values()).map((p) => {
      const clean = { ...p };
      delete (clean as any).password;
      return clean;
    });
  }

  public async getProfile(id: string): Promise<ConnectionProfile | undefined> {
    const p = this.profiles.get(id);
    if (!p) return undefined;
    const clean = { ...p };
    delete (clean as any).password;
    return this.withSshSecrets(clean);
  }

  public async saveProfile(profile: ConnectionProfile, password?: string): Promise<string> {
    this.assertWritable();
    const id = profile.id && profile.id.trim() !== '' ? profile.id : crypto.randomUUID();
    const trimmedName = (profile.name || '').trim();
    if (!trimmedName) {
      throw new Error('Connection Name cannot be empty');
    }

    const normalizedName = trimmedName.toLowerCase();
    for (const existing of this.profiles.values()) {
      if (existing.id !== id && existing.name.trim().toLowerCase() === normalizedName) {
        throw new Error(`Connection name "${trimmedName}" already exists. Please use a unique name.`);
      }
    }

    const storedProfile: ConnectionProfile = {
      ...profile,
      id,
      name: trimmedName,
    };
    delete (storedProfile as any).password;
    const uri = uriCredentials(profile);
    if (uri) Object.assign(storedProfile, { host: uri.host, username: uri.username });

    const profiles = new Map(this.profiles).set(id, storedProfile);
    const vault = new Map(this.encryptedVault);
    const transient = new Map(this.transientPasswords);
    // this.plaintextSsh stays as it is until the files are written
    const plaintext = new Map(this.plaintextSsh);
    const save = profile.savePassword !== false;
    const store = (key: string, value: string) => {
      plaintext.delete(key);
      if (save) {
        vault.set(key, this.encrypt(value));
        transient.delete(key);
      } else {
        // In-memory mode: do not persist to vault
        transient.set(key, value);
        vault.delete(key);
      }
    };

    // "Save password" switched off: from the vault to memory. One that cannot be decrypted is dropped.
    const release = (key: string) => {
      try {
        store(key, this.readSecret(key)!);
      } catch {
        vault.delete(key);
      }
    };

    // Password handling
    const typed = password ?? profile.password;
    const resolvedPassword = uri ? choosePassword(uri, profile.username, typed) : typed;
    const hasExistingPassword = this.encryptedVault.has(id) || this.transientPasswords.has(id);
    if (resolvedPassword !== undefined && !(resolvedPassword === '' && hasExistingPassword)) {
      store(id, resolvedPassword);
    } else if (save && transient.has(id)) {
      store(id, transient.get(id)!);
    } else if (!save && vault.has(id)) {
      release(id);
    }

    // SSH secrets: blank keeps the stored one, moved to where "save password" now puts it
    if (profile.ssh) storedProfile.ssh = { ...profile.ssh };
    for (const field of SSH_SECRETS) {
      const key = sshKey(id, field);
      delete storedProfile.ssh?.[field];
      const supplied = profile.ssh?.[field];
      if (!profile.ssh) {
        vault.delete(key);
        transient.delete(key);
        plaintext.delete(key);
      } else if (supplied) {
        store(key, String(supplied));
      } else if (save && transient.has(key)) {
        store(key, transient.get(key)!);
      } else if (!save && vault.has(key)) {
        release(key);
      }
    }

    this.persist(profiles, vault, transient, plaintext);
    return id;
  }

  /** Adds connections from a file, all in one write: all of them or, when that fails, none */
  public async importProfiles(entries: PortableConnection[], onDuplicate: DuplicateAction): Promise<ImportResult> {
    this.assertWritable();
    const profiles = new Map(this.profiles);
    const taken = new Set([...profiles.values()].map((p) => p.name.trim().toLowerCase()));
    let imported = 0;
    for (const entry of entries) {
      const wanted = entry.name.trim();
      let name = wanted;
      if (taken.has(name.toLowerCase())) {
        if (onDuplicate === 'skip') continue;
        for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${wanted} (${n})`;
      }
      taken.add(name.toLowerCase());
      // a new id: one from the file could take over a saved connection and its password
      const id = crypto.randomUUID();
      const profile = { ...entry, id, name };
      // ConnectionTransferService has taken them out already; this is the last stop before the disk
      if (holdsUriPassword(profile)) {
        throw new Error(`Connection "${wanted}" was not imported: its MongoDB host holds a username and password, or cannot be read. Nothing was imported.`);
      }
      profiles.set(id, profile);
      imported++;
    }
    if (imported > 0) {
      this.persist(profiles, new Map(this.encryptedVault), new Map(this.transientPasswords), new Map(this.plaintextSsh));
    }
    return { imported, skipped: entries.length - imported };
  }

  public async deleteProfile(id: string): Promise<void> {
    this.assertWritable();
    this.migrate(); // otherwise rewriting profiles.json would drop the other profiles' old secrets
    const profiles = new Map(this.profiles);
    profiles.delete(id);
    const vault = new Map(this.encryptedVault);
    const transient = new Map(this.transientPasswords);
    for (const key of [id, ...SSH_SECRETS.map((field) => sshKey(id, field))]) {
      vault.delete(key);
      transient.delete(key);
    }
    // profiles first: a failure in between leaves an unused secret, not a profile without one
    this.saveProfilesToDisk(profiles);
    this.saveVaultToDisk(vault);
    this.transientPasswords = transient;
  }

  public async getPassword(profileId: string): Promise<string | undefined> {
    return this.readSecret(profileId);
  }

  private get hostKeysFilePath(): string {
    return path.join(this.storageDir, 'known_hosts.json');
  }

  private readHostKeys(): Record<string, string> {
    try {
      const data = JSON.parse(fs.readFileSync(this.hostKeysFilePath, 'utf8'));
      if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('unexpected content');
      return data;
    } catch (err: any) {
      if (err?.code === 'ENOENT') return {};
      throw new Error(
        `${this.hostKeysFilePath} is damaged or cannot be read, so SSH host keys cannot be checked. Restore it from ${this.hostKeysFilePath}.bak.`
      );
    }
  }

  /** The SSH host key fingerprint trusted for "host:port" */
  public getHostKey(hostPort: string): string | undefined {
    return this.readHostKeys()[hostPort];
  }

  public setHostKey(hostPort: string, fingerprint: string): void {
    const keys = { ...this.readHostKeys(), [hostPort]: fingerprint };
    this.writeFileSafely(this.hostKeysFilePath, JSON.stringify(keys, null, 2));
  }

  public clearTransientPasswords(): void {
    this.transientPasswords.clear();
  }
}
