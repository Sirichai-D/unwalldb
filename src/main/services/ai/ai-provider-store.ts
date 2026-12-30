import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { app, safeStorage } from 'electron';
import {
  AI_TIMEOUT_DEFAULT_SEC,
  AI_TIMEOUT_MAX_SEC,
  AI_TIMEOUT_MIN_SEC,
  type AiConfigSnapshot,
  type AiProviderInput,
  type AiProviderKind,
  type AiProviderSummary,
  type AiSaveResult,
  type AiSaveSettingsRequest,
  type AiSchemaPolicy,
  type AiSettings,
  type AiThinking,
} from '@shared/types/ai';

export interface AiProviderStoreOptions {
  storageDir?: string;
  fallbackKey?: Buffer;
}

export interface AiResolvedProvider {
  chatUrl: string;
  apiKey?: string;
  kind: AiProviderKind;
  thinking?: AiThinking;
}

export interface AiActiveTarget extends AiResolvedProvider {
  providerId: string;
  providerName: string;
  model: string;
  timeoutSec: number;
  schemaPolicy: AiSchemaPolicy;
  version: number;
}

type StoredProvider = Omit<AiProviderSummary, 'hasKey' | 'keyLast4' | 'inUse'>;

const KINDS: AiProviderKind[] = ['local', 'internal', 'external'];
const THINKING: AiThinking[] = ['default', 'off'];
const POLICIES: AiSchemaPolicy[] = ['sql-only', 'selected-only', 'referenced-and-selected', 'all-names-local'];
const NAME_MAX = 60;
const DECRYPT_ERROR = "Saved API key can't be decrypted, re-enter it";
const ALL_NAMES_ERROR = 'An external provider cannot be given all table and column names';
const KEY_CHARS_ERROR = 'The API key must not contain spaces or non-ASCII characters';
const REKEY_ERROR = 'Re-enter the API key for the new address';
// Anything else is not a valid header value, and the error for that would repeat the key
const isHeaderSafe = (key: string) => /^[\x21-\x7e]+$/.test(key);

const builtinOllama = (now: string): StoredProvider => ({
  id: 'builtin-ollama',
  name: 'Ollama (Local)',
  kind: 'local',
  chatUrl: 'http://localhost:11434/v1/chat/completions',
  builtin: 'ollama',
  createdAt: now,
  updatedAt: now,
});

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isProviderList = (data: unknown) =>
  Array.isArray(data) &&
  data.every(
    (p) =>
      isObject(p) &&
      [p.id, p.name, p.createdAt, p.updatedAt].every((v) => typeof v === 'string') &&
      KINDS.includes(p.kind) &&
      typeof p.chatUrl === 'string' &&
      URL.canParse(p.chatUrl) &&
      (p.model === undefined || typeof p.model === 'string') &&
      (p.thinking === undefined || THINKING.includes(p.thinking))
  );

const isSettings = (data: unknown) =>
  isObject(data) &&
  (data.providerId === null || typeof data.providerId === 'string') &&
  typeof data.model === 'string' &&
  Number.isInteger(data.timeoutSec) &&
  POLICIES.includes(data.schemaPolicy) &&
  Number.isInteger(data.version);

const isVault = (data: unknown) => isObject(data) && Object.values(data).every((v) => typeof v === 'string');

/** The normalised URL. The messages never repeat what was typed: it may hold a password. */
function checkUrl(raw: unknown, kind: AiProviderKind): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!URL.canParse(text)) throw new Error('Enter a valid URL');
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The URL must start with http:// or https://');
  if (url.username || url.password) throw new Error('The URL must not contain a username or password');
  // url.search and url.hash are empty for a bare "?" or "#"
  if (/[?#]/.test(text)) throw new Error('The URL must not contain "?" or "#"');
  if (!url.pathname.endsWith('/chat/completions')) throw new Error('The URL must end with /chat/completions');
  if (kind === 'external' && url.protocol !== 'https:') throw new Error('An external provider needs an https:// URL');
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(\.\d+){3}$/.test(url.hostname);
  if (kind === 'local' && !loopback) {
    throw new Error('A local provider URL must point at this computer; use Internal for another machine');
  }
  return url.href;
}

function failure(error: string): AiSaveResult {
  return { ok: false, error };
}

export class AiProviderStore {
  private readonly providersPath: string;
  private readonly settingsPath: string;
  private readonly vaultPath: string;
  private readonly fallbackKey: Buffer;

  private providers: StoredProvider[];
  private settings: AiSettings;
  // providerId -> encrypted key
  private vault: Map<string, string>;
  // Set when a file exists but cannot be used; saving would overwrite it, so saving is refused
  private loadError?: string;

  constructor(options: AiProviderStoreOptions = {}) {
    const dir =
      options.storageDir ??
      (process.env.VITEST ? path.join(os.tmpdir(), `unwalldb-vitest-ai-${process.pid}`) : app.getPath('userData'));
    this.providersPath = path.join(dir, 'ai-providers.json');
    this.settingsPath = path.join(dir, 'ai-settings.json');
    this.vaultPath = path.join(dir, 'ai-vault.enc');
    this.fallbackKey =
      options.fallbackKey ??
      crypto.createHash('sha256').update(`${os.hostname()}-${os.platform()}-${os.arch()}-unwalldb-salt`).digest();

    this.providers = (this.readJson(this.providersPath, isProviderList) as StoredProvider[] | undefined) ?? [];
    const builtin = builtinOllama(new Date().toISOString());
    if (!this.providers.some((p) => p.id === builtin.id)) this.providers.unshift(builtin);
    this.settings = (this.readJson(this.settingsPath, isSettings) as AiSettings | undefined) ?? {
      providerId: null,
      model: '',
      timeoutSec: AI_TIMEOUT_DEFAULT_SEC,
      schemaPolicy: 'selected-only',
      version: 0,
    };
    this.vault = new Map(Object.entries((this.readJson(this.vaultPath, isVault) as Record<string, string>) ?? {}));
  }

  getConfig(): AiConfigSnapshot {
    const providers = this.providers.map((p): AiProviderSummary => {
      let key: string | undefined;
      try {
        key = this.readKey(p.id);
      } catch {
        // reported when the key is needed
      }
      // Saved before models were kept per provider: the active one's model is in the settings
      const model = p.model ?? (p.id === this.settings.providerId && this.settings.model ? this.settings.model : undefined);
      return {
        ...p,
        ...(model ? { model } : {}),
        hasKey: this.vault.has(p.id),
        ...(key && key.length >= 12 ? { keyLast4: key.slice(-4) } : {}),
        inUse: p.id === this.settings.providerId,
      };
    });
    return {
      providers,
      settings: { ...this.settings },
      ...(this.loadError ? { loadError: this.loadError } : {}),
    };
  }

  saveProvider(input: AiProviderInput): AiSaveResult {
    return this.write(() => {
      const existing = input.id ? this.find(input.id) : undefined;
      if (input.id && !existing) return 'AI provider not found';

      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) return 'Name is required';
      if (name.length > NAME_MAX) return `Name must be at most ${NAME_MAX} characters`;
      const lower = name.toLowerCase();
      if (this.providers.some((p) => p !== existing && p.name.toLowerCase() === lower)) {
        return `An AI provider named "${name}" already exists`;
      }
      const { kind } = input;
      if (!KINDS.includes(kind)) return 'Unknown provider type';
      if (input.thinking !== undefined && !THINKING.includes(input.thinking)) return 'Unknown thinking setting';
      if (existing?.builtin && (name !== existing.name || kind !== existing.kind)) {
        return 'The name and type of the built-in Ollama provider cannot be changed';
      }
      const chatUrl = checkUrl(input.chatUrl, kind);

      const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
      if (apiKey && !isHeaderSafe(apiKey)) return KEY_CHARS_ERROR;

      const originChanged = !!existing && new URL(existing.chatUrl).origin !== new URL(chatUrl).origin;
      const hadKey = !!existing && this.vault.has(existing.id);
      if (originChanged && hadKey && !apiKey && !input.clearKey) return REKEY_ERROR;

      const active = !!existing && this.settings.providerId === existing.id;
      if (active && kind === 'external' && this.settings.schemaPolicy === 'all-names-local') return ALL_NAMES_ERROR;

      const encrypted = apiKey ? this.encrypt(apiKey) : undefined;
      const now = new Date().toISOString();
      const id = existing?.id ?? crypto.randomUUID();
      const saved: StoredProvider = {
        ...(existing ?? { id, createdAt: now }),
        name,
        kind,
        chatUrl,
        ...(input.thinking ? { thinking: input.thinking } : {}),
        updatedAt: now,
      };
      const providers = existing ? this.providers.map((p) => (p === existing ? saved : p)) : [...this.providers, saved];

      // First, so the version is never behind the address in use
      if (active && (name !== existing.name || kind !== existing.kind || chatUrl !== existing.chatUrl)) {
        this.saveSettingsFile({ ...this.settings, version: this.settings.version + 1, updatedAt: now });
      }

      const vault = new Map(this.vault);
      if (input.clearKey) vault.delete(id);
      if (encrypted) vault.set(id, encrypted);

      // A key must never be on disk next to an address it was not entered for
      if (originChanged) {
        if (hadKey) {
          const without = new Map(this.vault);
          without.delete(id);
          this.saveVaultFile(without);
        }
        this.saveProvidersFile(providers);
        if (encrypted) this.saveVaultFile(vault);
      } else {
        if (encrypted || (input.clearKey && hadKey)) this.saveVaultFile(vault);
        this.saveProvidersFile(providers);
      }
    });
  }

  deleteProvider(id: string): AiSaveResult {
    return this.write(() => {
      const existing = this.find(id);
      if (!existing) return 'AI provider not found';
      if (existing.builtin) return 'The built-in Ollama provider cannot be deleted';
      if (this.settings.providerId === id) return 'Cannot delete the active AI provider';
      // The key first: after a failure the provider is still listed, so deleting can be tried again
      if (this.vault.has(id)) {
        const vault = new Map(this.vault);
        vault.delete(id);
        this.saveVaultFile(vault);
      }
      this.saveProvidersFile(this.providers.filter((p) => p !== existing));
    });
  }

  /** The timeout and policy. Never changes which provider and model are in use: that is setActive. */
  saveSettings(next: AiSaveSettingsRequest): AiSaveResult {
    return this.write(() => {
      const { timeoutSec, schemaPolicy } = next;
      if (!Number.isInteger(timeoutSec) || timeoutSec < AI_TIMEOUT_MIN_SEC || timeoutSec > AI_TIMEOUT_MAX_SEC) {
        return `Timeout must be a whole number from ${AI_TIMEOUT_MIN_SEC} to ${AI_TIMEOUT_MAX_SEC} seconds`;
      }
      if (!POLICIES.includes(schemaPolicy)) return 'Unknown schema sharing policy';
      const active = this.settings.providerId === null ? undefined : this.find(this.settings.providerId);
      if (schemaPolicy === 'all-names-local' && active?.kind === 'external') return ALL_NAMES_ERROR;
      if (timeoutSec === this.settings.timeoutSec && schemaPolicy === this.settings.schemaPolicy) return;
      this.saveSettingsFile({
        ...this.settings,
        timeoutSec,
        schemaPolicy,
        version: this.settings.version + 1,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  /** Turns thinking off, or back to the model's default, for one provider. Changes where nothing is sent. */
  setProviderThinking(next: { providerId: string; thinking: AiThinking }): AiSaveResult {
    return this.write(() => {
      const provider = this.find(next.providerId);
      if (!provider) return 'AI provider not found';
      if (!THINKING.includes(next.thinking)) return 'Unknown thinking setting';
      if ((provider.thinking ?? 'default') === next.thinking) return;
      const now = new Date().toISOString();
      this.saveProvidersFile(
        this.providers.map((p) => (p === provider ? { ...p, thinking: next.thinking, updatedAt: now } : p))
      );
    });
  }

  /** Remembers a provider's model. Never changes the model in use, even for the active provider. */
  setProviderModel(next: { providerId: string; model: string }): AiSaveResult {
    return this.write(() => {
      const provider = this.find(next.providerId);
      if (!provider) return 'AI provider not found';
      const model = typeof next.model === 'string' ? next.model.trim() : '';
      if (!model) return 'Select a model';
      if (provider.model !== model) {
        this.saveProvidersFile(this.providers.map((p) => (p === provider ? { ...p, model } : p)));
      }
    });
  }

  /**
   * Makes a provider and model the ones in use, or turns the assistant off with null. All Table
   * Names never goes to an external provider, so that policy becomes Selected Tables Only.
   */
  setActive(next: { providerId: string | null; model: string }): AiSaveResult {
    return this.write(() => {
      const { providerId } = next;
      const provider = providerId === null ? undefined : this.find(providerId);
      if (providerId !== null && !provider) return 'AI provider not found';
      const model = provider && typeof next.model === 'string' ? next.model.trim() : '';
      if (provider && !model) return 'Select a model';

      if (provider && provider.model !== model) {
        this.saveProvidersFile(this.providers.map((p) => (p === provider ? { ...p, model } : p)));
      }
      const downgrade = provider?.kind === 'external' && this.settings.schemaPolicy === 'all-names-local';
      this.saveSettingsFile({
        ...this.settings,
        providerId,
        model,
        ...(downgrade ? { schemaPolicy: 'selected-only' as const } : {}),
        version: this.settings.version + 1,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  /**
   * Main process only: the address and key in the provider form, for a check before saving. Writes
   * nothing. Throws with the message saving would give. A saved key is used only at its own origin.
   */
  resolveDraft(input: AiProviderInput): AiResolvedProvider {
    if (this.loadError) throw new Error(this.loadError);
    const existing = input.id ? this.find(input.id) : undefined;
    if (input.id && !existing) throw new Error('AI provider not found');
    if (!KINDS.includes(input.kind)) throw new Error('Unknown provider type');
    const chatUrl = checkUrl(input.chatUrl, input.kind);
    const typed = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (typed && !isHeaderSafe(typed)) throw new Error(KEY_CHARS_ERROR);
    if (typed || input.clearKey || !existing || !this.vault.has(existing.id)) {
      return { chatUrl, apiKey: typed || undefined, kind: input.kind };
    }
    if (new URL(existing.chatUrl).origin !== new URL(chatUrl).origin) throw new Error(REKEY_ERROR);
    return { chatUrl, apiKey: this.readKey(existing.id), kind: input.kind };
  }

  /** Main process only: the result holds the key. */
  resolveProvider(id: string): AiResolvedProvider | null {
    const provider = this.loadError ? undefined : this.find(id);
    if (!provider) return null;
    return {
      chatUrl: provider.chatUrl,
      apiKey: this.readKey(id),
      kind: provider.kind,
      ...(provider.thinking === 'off' ? { thinking: 'off' as const } : {}),
    };
  }

  /** Main process only: the result holds the key. */
  resolveActiveTarget(): AiActiveTarget | null {
    const { providerId, model, timeoutSec, schemaPolicy, version } = this.settings;
    const target = providerId === null ? null : this.resolveProvider(providerId);
    if (!target) return null;
    return {
      ...target,
      providerId: providerId!,
      providerName: this.find(providerId!)!.name,
      model,
      timeoutSec,
      schemaPolicy,
      version,
    };
  }

  private find(id: string): StoredProvider | undefined {
    return this.providers.find((p) => p.id === id);
  }

  /** Runs a save. `change` returns why it refuses, or nothing once everything is written. */
  private write(change: () => string | void): AiSaveResult {
    if (this.loadError) return failure(this.loadError);
    try {
      const refused = change();
      return refused ? failure(refused) : { ok: true, config: this.getConfig() };
    } catch (err: any) {
      // A file system error's message holds full paths; its code says enough
      return failure(err?.code ? `Could not save the AI settings (${err.code})` : err.message);
    }
  }

  /** Undefined when the file does not exist, or cannot be used (which sets loadError). */
  private readJson(filePath: string, isValid: (data: unknown) => boolean): unknown {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!isValid(data)) throw new Error('unexpected content');
      return data;
    } catch (err: any) {
      if (err?.code === 'ENOENT') return undefined;
      console.error(`[AiProviderStore] Error reading ${filePath}:`, err);
      this.loadError ??= `${filePath} is damaged or cannot be read, so AI settings are not changed. Restore it from ${filePath}.bak (if it exists) and restart.`;
      return undefined;
    }
  }

  /**
   * Replaces the file in one step, keeping the previous one as .bak. With `backup`, that is written
   * as the .bak instead, for a previous file that must not be copied.
   */
  private writeFileSafely(filePath: string, content: string, backup?: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flush: true });
    if (backup !== undefined) fs.writeFileSync(`${filePath}.bak`, backup, 'utf8');
    else if (fs.existsSync(filePath)) fs.copyFileSync(filePath, `${filePath}.bak`);
    fs.renameSync(tmp, filePath);
  }

  private saveProvidersFile(providers: StoredProvider[]): void {
    this.writeFileSafely(this.providersPath, JSON.stringify(providers, null, 2));
    this.providers = providers;
  }

  private saveSettingsFile(settings: AiSettings): void {
    this.writeFileSafely(this.settingsPath, JSON.stringify(settings, null, 2));
    this.settings = settings;
  }

  private saveVaultFile(vault: Map<string, string>): void {
    const content = JSON.stringify(Object.fromEntries(vault), null, 2);
    // a removed or replaced key must not live on in the .bak
    const dropped = [...this.vault].some(([id, value]) => vault.get(id) !== value);
    this.writeFileSafely(this.vaultPath, content, dropped ? content : undefined);
    this.vault = vault;
  }

  private encrypt(text: string): string {
    try {
      if (safeStorage?.isEncryptionAvailable?.()) {
        return `dpapi:${safeStorage.encryptString(text).toString('base64')}`;
      }
    } catch {}

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.fallbackKey, iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return `aes-gcm:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')}`;
  }

  /** The saved key, or undefined when there is none. Throws when it cannot be decrypted. */
  private readKey(id: string): string | undefined {
    const stored = this.vault.get(id);
    if (stored === undefined) return undefined;
    try {
      if (stored.startsWith('dpapi:')) {
        return safeStorage.decryptString(Buffer.from(stored.slice(6), 'base64'));
      }
      if (stored.startsWith('aes-gcm:')) {
        const payload = Buffer.from(stored.slice(8), 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.fallbackKey, payload.subarray(0, 12), {
          authTagLength: 16,
        });
        decipher.setAuthTag(payload.subarray(12, 28));
        return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
      }
    } catch {
      // the fixed message below
    }
    throw new Error(DECRYPT_ERROR);
  }
}
