// "Bring your own broker" sessions. Multiple broker accounts per visitor (same or different brokers), held in the hub's
// memory only. Session ids are unguessable random values carried in an HttpOnly cookie (dot-separated when multiple);
// nothing about a session is ever written to disk or logged.

import { randomBytes } from 'node:crypto';
import type { HubConfig } from './config';
import { next0600Ist } from './brokers/groww';
import type { BrokerLink } from './brokers/types';

export const COOKIE_PERSONAL = 'zt_ps';
export const MAX_PERSONAL_ACCOUNTS = 12;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Parse one or more dot-separated session ids from the `zt_ps` cookie (deduped, capped). */
export function parsePersonalIds(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split('.')) {
    if (!SESSION_ID_RE.test(part) || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
    if (out.length >= MAX_PERSONAL_ACCOUNTS) break;
  }
  return out;
}

/** Serialize session ids back into the `zt_ps` cookie value (deduped, capped). */
export function serializePersonalIds(ids: readonly string[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!SESSION_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_PERSONAL_ACCOUNTS) break;
  }
  return out.join('.');
}

export class PersonalSession {
  lastSeen: number;
  expired = false;
  /** public opaque identifier exposed to the browser (never the cookie session id secret) */
  readonly accountId: string;
  /** number of live browser sockets bound to this session (managed by the hub) */
  sockets = 0;
  /** run when the session is dropped (the trade module closes its proxy connection here) */
  readonly closers: Array<() => void> = [];
  constructor(
    readonly id: string,
    readonly link: BrokerLink,
    readonly createdAt: number,
    private readonly onInvalid: (s: PersonalSession, reason: string) => void,
    readonly alias?: string,
    readonly loginMode?: 'daily' | 'auto',
  ) {
    this.lastSeen = createdAt;
    this.accountId = randomBytes(9).toString('base64url');
  }

  /** the broker rejected the login on the stream or a REST call: the session is over */
  invalidate(reason: string): void {
    if (this.expired) return;
    this.expired = true;
    this.onInvalid(this, reason);
  }
}

export class PersonalSessions {
  private readonly m = new Map<string, PersonalSession>();

  constructor(
    private readonly cfg: HubConfig,
    private readonly now: () => number,
    private readonly onInvalid: (s: PersonalSession, reason: string) => void,
  ) {}

  get size(): number {
    return this.m.size;
  }

  /** returns null when the table is full */
  create(link: BrokerLink, alias?: string, loginMode?: 'daily' | 'auto'): PersonalSession | null {
    this.sweep();
    if (this.m.size >= this.cfg.limits.maxPersonalSessions) return null;
    const id = randomBytes(32).toString('base64url');
    const s = new PersonalSession(id, link, this.now(), this.onInvalid, alias, loginMode);
    this.m.set(id, s);
    return s;
  }

  endOf(s: PersonalSession): number {
    const ttl = s.createdAt + this.cfg.timing.personalSessionTtlMs;
    let end = s.link.expiresAt !== undefined ? Math.min(ttl, s.link.expiresAt) : ttl;
    if (s.loginMode === 'daily') end = Math.min(end, next0600Ist(s.createdAt));
    return end;
  }

  get(id: string | undefined): PersonalSession | undefined {
    if (!id || id.length > 64) return undefined;
    const s = this.m.get(id);
    if (!s) return undefined;
    if (s.expired || this.now() >= this.endOf(s)) {
      this.drop(id);
      return undefined;
    }
    s.lastSeen = this.now();
    return s;
  }

  /** return all live non-expired sessions in the given order */
  getMany(ids: readonly string[]): PersonalSession[] {
    const out: PersonalSession[] = [];
    for (const id of ids) {
      const s = this.get(id);
      if (s) out.push(s);
    }
    return out;
  }

  drop(id: string): PersonalSession | undefined {
    const s = this.m.get(id);
    this.m.delete(id);
    try {
      s?.link.close();
    } catch {
      /* closing must never throw into the caller */
    }
    for (const c of s?.closers ?? []) {
      try {
        c();
      } catch {
        /* same */
      }
    }
    return s;
  }

  /** remove sessions whose login ended; returns them so the hub can tell their browsers */
  sweep(): PersonalSession[] {
    const t = this.now();
    const gone: PersonalSession[] = [];
    for (const [id, s] of this.m) {
      if (s.expired || t >= this.endOf(s)) {
        gone.push(s);
        this.drop(id);
      }
    }
    return gone;
  }

  closeAll(): void {
    for (const id of [...this.m.keys()]) this.drop(id);
  }
}
