// Multi-account saved broker profiles kept in THIS browser only (localStorage).
// Saves ALL fields except one-time 6-digit TOTP codes so next day a trader only enters the new 6-digit TOTP
// (works for 2, 3, 4+ accounts of the same broker — e.g. multiple Kotak Neo or Angel One accounts).
// Optional passphrase encryption uses AES-GCM + PBKDF2-SHA-256 (matching BrokerVault).

import { MemoryStorage, defaultStorage, type StorageLike } from '../ai/store';
import { MIN_PASSPHRASE, WrongPassphrase } from './brokerStore';

export const SAVED_ACCOUNTS_KEY = 'hdc.savedAccounts.v1';
const DEFAULT_ITERATIONS = 600_000;
const MAX_ACCOUNTS = 20;
const MAX_FIELDS = 12;
const MAX_VALUE = 4000;

interface Sealed {
  salt: string;
  iv: string;
  ct: string;
  iter: number;
}

interface StoredProfile {
  id: string;
  broker: string;
  label: string;
  alias?: string;
  loginMode: 'daily' | 'auto';
  savedAt: number;
  rejectedAt?: number;
  plain?: Record<string, string>;
  enc?: Sealed;
}

interface StoreShape {
  v: 1;
  items: StoredProfile[];
}

export interface SavedAccountSummary {
  id: string;
  broker: string;
  label: string;
  alias?: string;
  loginMode: 'daily' | 'auto';
  savedAt: number;
  encrypted: boolean;
  rejectedAt?: number;
}

export interface SaveProfileInput {
  broker: string;
  brokerName: string;
  /** fields after stripping any one-time 6-digit TOTP code */
  fields: Record<string, string>;
  alias?: string;
  loginMode: 'daily' | 'auto';
  passphrase?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,30}$/;
const BROKER_RE = /^[a-z][a-z0-9_]{0,20}$/;

function cleanFields(v: unknown): Record<string, string> | null {
  if (!isObj(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_FIELDS) break;
    if (KEY_RE.test(k) && typeof x === 'string' && x.length <= MAX_VALUE) out[k] = x;
  }
  return out;
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const b64 = (u: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Stable, secret-free key for identifying one account inside the browser store. */
export function profileIdOf(broker: string, fields: Record<string, string>, alias?: string): string {
  const cleanAlias = alias?.trim().toLowerCase();
  if (cleanAlias) return `${broker}:alias:${fnv1a(cleanAlias)}`;
  const code = (fields.ucc || fields.clientCode || '').trim().toLowerCase();
  if (code) return `${broker}:code:${code}`;
  const key = fields.apiKey || fields.token || fields.consumerKey || fields.mobile || '';
  return `${broker}:h:${fnv1a(key)}`;
}

/** Human-readable, secret-free label shown in the Saved Accounts list. */
export function profileLabelOf(brokerName: string, fields: Record<string, string>, alias?: string): string {
  const cleanAlias = alias?.trim();
  if (cleanAlias) return `${brokerName} · ${cleanAlias}`;
  const code = (fields.ucc || fields.clientCode || '').trim();
  if (code) return `${brokerName} · ${code}`;
  return `${brokerName} · Saved account`;
}

export class SavedAccountsStore {
  private readonly storage: StorageLike;
  private readonly now: () => number;
  private readonly iterations: number;
  private readonly crypto: Crypto | undefined;
  private listeners = new Set<() => void>();
  private unlocked = new Map<string, Record<string, string>>();

  constructor(o: { storage?: StorageLike; now?: () => number; iterations?: number; crypto?: Crypto } = {}) {
    this.storage = o.storage ?? defaultStorage();
    this.now = o.now ?? Date.now;
    this.iterations = o.iterations ?? DEFAULT_ITERATIONS;
    this.crypto = o.crypto ?? globalThis.crypto;
  }

  get persistent(): boolean {
    return !(this.storage instanceof MemoryStorage);
  }
  get canEncrypt(): boolean {
    return !!this.crypto?.subtle;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  private read(): StoreShape {
    try {
      const raw = this.storage.getItem(SAVED_ACCOUNTS_KEY);
      if (!raw) return { v: 1, items: [] };
      const j = JSON.parse(raw) as unknown;
      if (!isObj(j) || j.v !== 1 || !Array.isArray(j.items)) return { v: 1, items: [] };
      const items: StoredProfile[] = [];
      for (const e of j.items) {
        if (!isObj(e) || typeof e.id !== 'string' || typeof e.broker !== 'string' || !BROKER_RE.test(e.broker) || typeof e.label !== 'string' || typeof e.savedAt !== 'number') continue;
        const p: StoredProfile = {
          id: e.id.slice(0, 80),
          broker: e.broker,
          label: e.label.slice(0, 80),
          loginMode: e.loginMode === 'auto' ? 'auto' : 'daily',
          savedAt: e.savedAt,
          ...(typeof e.alias === 'string' && e.alias ? { alias: e.alias.slice(0, 40) } : {}),
          ...(typeof e.rejectedAt === 'number' ? { rejectedAt: e.rejectedAt } : {}),
        };
        if (isObj(e.enc) && typeof e.enc.salt === 'string' && typeof e.enc.iv === 'string' && typeof e.enc.ct === 'string' && typeof e.enc.iter === 'number') {
          p.enc = { salt: e.enc.salt, iv: e.enc.iv, ct: e.enc.ct, iter: e.enc.iter };
        } else {
          const clean = cleanFields(e.plain);
          if (!clean) continue;
          p.plain = clean;
        }
        items.push(p);
      }
      return { v: 1, items: items.slice(0, MAX_ACCOUNTS) };
    } catch {
      return { v: 1, items: [] };
    }
  }

  private write(s: StoreShape): void {
    try {
      if (s.items.length === 0) this.storage.removeItem(SAVED_ACCOUNTS_KEY);
      else this.storage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(s));
    } catch {
      /* storage unavailable */
    }
    this.emit();
  }

  list(): SavedAccountSummary[] {
    return this.read()
      .items.map((p) => ({
        id: p.id,
        broker: p.broker,
        label: p.label,
        ...(p.alias ? { alias: p.alias } : {}),
        loginMode: p.loginMode,
        savedAt: p.savedAt,
        encrypted: !!p.enc,
        ...(p.rejectedAt !== undefined ? { rejectedAt: p.rejectedAt } : {}),
      }))
      .sort((a, b) => b.savedAt - a.savedAt);
  }

  has(id: string): boolean {
    return this.read().items.some((p) => p.id === id);
  }

  isEncrypted(id: string): boolean {
    return !!this.read().items.find((p) => p.id === id)?.enc;
  }

  isReadable(id: string): boolean {
    const p = this.read().items.find((x) => x.id === id);
    return !!p && (!p.enc || this.unlocked.has(id));
  }

  async save(input: SaveProfileInput): Promise<SavedAccountSummary | null> {
    if (!BROKER_RE.test(input.broker)) throw new Error('unknown broker');
    const clean = cleanFields(input.fields) ?? {};
    const alias = input.alias?.trim().slice(0, 32) || undefined;
    const id = profileIdOf(input.broker, clean, alias);
    const label = profileLabelOf(input.brokerName, clean, alias);
    const entry: StoredProfile = {
      id,
      broker: input.broker,
      label,
      ...(alias ? { alias } : {}),
      loginMode: input.loginMode,
      savedAt: this.now(),
    };
    if (input.passphrase) {
      if (input.passphrase.length < MIN_PASSPHRASE) throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`);
      entry.enc = await this.seal(id, clean, input.passphrase);
    } else {
      entry.plain = clean;
    }
    const s = this.read();
    const rest = s.items.filter((x) => x.id !== id);
    const next = [entry, ...rest].slice(0, MAX_ACCOUNTS);
    this.unlocked.set(id, clean);
    this.write({ v: 1, items: next });
    return this.list().find((x) => x.id === id) ?? null;
  }

  async open(id: string, passphrase?: string): Promise<Record<string, string> | null> {
    const p = this.read().items.find((x) => x.id === id);
    if (!p) return null;
    if (p.plain) return { ...p.plain };
    const cached = this.unlocked.get(id);
    if (cached) return { ...cached };
    if (!passphrase) throw new Error('These saved details are protected by a passphrase.');
    const fields = await this.unseal(id, p.enc!, passphrase);
    this.unlocked.set(id, fields);
    return { ...fields };
  }

  markRejected(id: string): void {
    const s = this.read();
    const p = s.items.find((x) => x.id === id);
    if (!p) return;
    p.rejectedAt = this.now();
    this.write(s);
  }

  clearRejected(id: string): void {
    const s = this.read();
    const p = s.items.find((x) => x.id === id);
    if (!p || p.rejectedAt === undefined) return;
    delete p.rejectedAt;
    this.write(s);
  }

  forget(id: string): void {
    const s = this.read();
    s.items = s.items.filter((x) => x.id !== id);
    this.unlocked.delete(id);
    this.write(s);
  }

  private async key(passphrase: string, salt: Uint8Array, iter: number, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
    const subtle = this.crypto?.subtle;
    if (!subtle) throw new Error('This browser cannot encrypt (WebCrypto is unavailable). Save without a passphrase, or do not save.');
    const base = await subtle.importKey('raw', new TextEncoder().encode(passphrase) as BufferSource, 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
  }

  private async seal(id: string, fields: Record<string, string>, passphrase: string): Promise<Sealed> {
    const c = this.crypto!;
    const salt = c.getRandomValues(new Uint8Array(16));
    const iv = c.getRandomValues(new Uint8Array(12));
    const key = await this.key(passphrase, salt, this.iterations, 'encrypt');
    const ct = new Uint8Array(await c.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: new TextEncoder().encode(id) as BufferSource }, key, new TextEncoder().encode(JSON.stringify(fields)) as BufferSource));
    return { salt: b64(salt), iv: b64(iv), ct: b64(ct), iter: this.iterations };
  }

  private async unseal(id: string, s: Sealed, passphrase: string): Promise<Record<string, string>> {
    const c = this.crypto!;
    let plain: ArrayBuffer;
    try {
      if (!Number.isInteger(s.iter) || s.iter < 1000 || s.iter > 5_000_000) throw new Error('bad iteration count');
      const key = await this.key(passphrase, unb64(s.salt), s.iter, 'decrypt');
      plain = await c.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) as BufferSource, additionalData: new TextEncoder().encode(id) as BufferSource }, key, unb64(s.ct) as BufferSource);
    } catch {
      throw new WrongPassphrase();
    }
    const fields = cleanFields(JSON.parse(new TextDecoder().decode(plain)) as unknown);
    if (!fields) throw new WrongPassphrase();
    return fields;
  }
}
