// Static-IP routing for ORDER traffic.
//
// Brokers (SEBI rule, from 1 April 2026) accept order calls only from an IP the account holder registered. A student's own static IP
// (bought from a proxy provider) reaches this hub as an HTTP/HTTPS proxy address. This module makes only the order calls go through it;
// prices, candles and login keep using the normal route.
//
// The proxy address is a SECRET (it usually carries a username and password) and also an address this server will connect to on the
// visitor's say-so. So it is validated like any user-supplied URL (SSRF): http/https only, no private / loopback / link-local /
// metadata hosts, resolved ONCE and then pinned to the checked address (no DNS rebinding between check and use). The password is
// registered with the log redactor and never returned; the visitor only gets "host:port, with login".

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { registerSecret, safeText } from '../util/log';
import { TradeError } from './types';

export class ProxyError extends TradeError {
  constructor(code: string, message: string, status = 400) {
    super(status, code, message);
    this.name = 'ProxyError';
  }
}

/** What the browser may know about the proxy — never the username or password. */
export interface ProxyInfo {
  /** "proxy.example.com:8080" */
  host: string;
  scheme: 'http' | 'https';
  login: boolean;
}

export interface EgressResult {
  ok: boolean;
  /** the IP the internet sees this hub as (no proxy) */
  direct?: string;
  /** the IP the internet sees through the proxy — THIS is the one to register with the broker */
  viaProxy?: string;
  /** both known and equal: the proxy did not change anything */
  same: boolean;
  message: string;
}

// ------------------------------------------------------------------------------------------------ address checks

/** True for an address no visitor-supplied proxy may point at: this machine, the LAN, link-local / cloud-metadata, reserved ranges. */
export function isPrivateAddress(raw: string): boolean {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const v = net.isIP(ip);
  if (v === 4) return isPrivateV4(ip);
  if (v === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped / compatible (::ffff:a.b.c.d or ::ffff:7f00:1): judge the embedded IPv4 address
    const mapped = /^(?:0{0,4}:){0,5}(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (mapped) return isPrivateV4(mapped[1]);
    const hex = /^(?:0{0,4}:){0,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
    if (hex) {
      const a = parseInt(hex[1], 16);
      const b = parseInt(hex[2], 16);
      return isPrivateV4(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
    }
    const first = parseInt(ip.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (ip.startsWith('64:ff9b:')) return true; // NAT64 can reach IPv4 private space
    if (ip.startsWith('2001:db8')) return true; // documentation
    return false;
  }
  return true; // not an address at all
}

function isPrivateV4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254 (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

// ------------------------------------------------------------------------------------------------ parsing

export interface ParsedProxy {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  user?: string;
  pass?: string;
}

/**
 * Accepts what proxy sellers hand out: `http://user:pass@host:port`, `https://host:port`, `user:pass@host:port`, `host:port`
 * and the very common `host:port:user:pass`.
 */
export function parseProxy(input: unknown): ParsedProxy {
  if (typeof input !== 'string') throw new ProxyError('bad_proxy', 'Enter the proxy address, for example http://user:password@host:port');
  const raw = input.trim();
  if (!raw || raw.length > 300) throw new ProxyError('bad_proxy', 'The proxy address is empty or too long.');
  if (/[\s\u0000-\u001f]/.test(raw)) throw new ProxyError('bad_proxy', 'The proxy address must not contain spaces.');
  let withScheme = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const parts = raw.split(':');
    if (!raw.includes('@') && parts.length >= 4 && /^\d{1,5}$/.test(parts[1])) {
      // host:port:user:pass
      const [h, p, u, ...rest] = parts;
      withScheme = `http://${encodeURIComponent(u)}:${encodeURIComponent(rest.join(':'))}@${h}:${p}`;
    } else {
      withScheme = `http://${raw}`;
    }
  }
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    throw new ProxyError('bad_proxy', 'That does not look like a proxy address. Example: http://user:password@host:port');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ProxyError('bad_proxy', 'Only HTTP or HTTPS proxies are supported (the address starts with http:// or https://).');
  if (u.pathname !== '/' && u.pathname !== '') throw new ProxyError('bad_proxy', 'A proxy address has no path — use just host and port.');
  if (u.search || u.hash) throw new ProxyError('bad_proxy', 'A proxy address has no query part.');
  if (!u.hostname) throw new ProxyError('bad_proxy', 'The proxy address has no host.');
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ProxyError('bad_proxy', 'The proxy port must be 1–65535.');
  const out: ParsedProxy = { scheme: u.protocol === 'https:' ? 'https' : 'http', host: u.hostname.replace(/^\[|\]$/g, ''), port };
  if (u.username || u.password) {
    out.user = safeDecode(u.username);
    out.pass = safeDecode(u.password);
  }
  return out;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export type LookupFn = (host: string) => Promise<string[]>;

const defaultLookup: LookupFn = async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);

export interface ResolvedProxy {
  info: ProxyInfo;
  /** the address to connect to, already checked and pinned */
  address: string;
  parsed: ParsedProxy;
}

/** Validate and resolve once. Every address the name resolves to must be public; the first one is used. */
export async function resolveProxy(input: unknown, o: { allowPrivate: boolean; lookup?: LookupFn }): Promise<ResolvedProxy> {
  const parsed = parseProxy(input);
  let addrs: string[];
  if (net.isIP(parsed.host)) addrs = [parsed.host];
  else {
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(parsed.host) && !o.allowPrivate) throw new ProxyError('proxy_private', 'That proxy address points to a private or local machine, which is not allowed.');
    try {
      addrs = await (o.lookup ?? defaultLookup)(parsed.host);
    } catch {
      throw new ProxyError('proxy_dns', 'Could not find that proxy host. Check the spelling.');
    }
  }
  if (addrs.length === 0) throw new ProxyError('proxy_dns', 'Could not find that proxy host. Check the spelling.');
  if (!o.allowPrivate && addrs.some(isPrivateAddress)) throw new ProxyError('proxy_private', 'That proxy address points to a private or local machine, which is not allowed.');
  const host = net.isIPv6(parsed.host) ? `[${parsed.host}]` : parsed.host;
  return { info: { host: `${host}:${parsed.port}`, scheme: parsed.scheme, login: parsed.user !== undefined }, address: addrs[0], parsed };
}

// ------------------------------------------------------------------------------------------------ the per-visitor network

export interface TradeNetOptions {
  allowPrivate: boolean;
  allowDirect: boolean;
  ipEchoUrl: string;
  timeoutMs: number;
  now: () => number;
  lookup?: LookupFn;
}

/**
 * One visitor's order network: nothing set = this server's own route (only allowed with TRADE_ALLOW_DIRECT); a proxy set = every
 * order call goes through it. A proxy must be "checked" (the IP seen through it differs from this server's) before orders may be sent.
 */
export class TradeNet {
  private proxy?: { info: ProxyInfo; agent: ProxyAgent; fetch: typeof fetch; dial: { scheme: 'http' | 'https'; address: string; port: number; servername?: string; auth?: string } };
  private verified?: { at: number; ip: string };
  private lastDirect?: string;
  private directSeen?: { ip: string; at: number };

  constructor(
    private readonly direct: typeof fetch,
    private readonly o: TradeNetOptions,
  ) {}

  get info(): ProxyInfo | undefined {
    return this.proxy?.info;
  }

  /** the IP orders will leave from, once it has been checked */
  get publicIp(): string | undefined {
    return this.verified?.ip;
  }

  get checkedAt(): number | undefined {
    return this.verified?.at;
  }

  /**
   * The DEFAULT IP: what the internet sees this server as when no proxy is used. Remembered for a minute so a screen that keeps asking
   * cannot make this server hammer the IP-echo service; if the service does not answer, the last IP seen is returned (it may be stale).
   */
  async defaultIp(): Promise<string | undefined> {
    const now = this.o.now();
    if (this.directSeen && now - this.directSeen.at < 60_000) return this.directSeen.ip;
    try {
      const res = await this.direct(this.o.ipEchoUrl, { signal: AbortSignal.timeout(this.o.timeoutMs), headers: { Accept: 'application/json, text/plain' } });
      const ip = res.ok ? parseEcho(await res.text()) : undefined;
      if (ip) {
        this.directSeen = { ip, at: now };
        this.lastDirect = ip;
        return ip;
      }
    } catch {
      /* fall back to the last IP seen */
    }
    return this.lastDirect;
  }

  async setProxy(input: unknown): Promise<ProxyInfo> {
    const r = await resolveProxy(input, { allowPrivate: this.o.allowPrivate, lookup: this.o.lookup });
    const p = r.parsed;
    if (p.user !== undefined) registerSecret(p.user);
    if (p.pass) registerSecret(p.pass);
    registerSecret(typeof input === 'string' ? input.trim() : undefined);
    const addr = net.isIPv6(r.address) ? `[${r.address}]` : r.address;
    const agent = new ProxyAgent({
      uri: `${p.scheme}://${addr}:${p.port}`,
      ...(p.user !== undefined ? { token: `Basic ${Buffer.from(`${p.user}:${p.pass ?? ''}`).toString('base64')}` } : {}),
      // an https proxy is still verified under its real name even though we connect to the pinned address
      ...(p.scheme === 'https' && !net.isIP(p.host) ? { proxyTls: { servername: p.host } } : {}),
      connectTimeout: this.o.timeoutMs,
    });
    this.proxy?.agent.close().catch(() => {});
    const auth = p.user !== undefined ? `Basic ${Buffer.from(`${p.user}:${p.pass ?? ''}`).toString('base64')}` : undefined;
    this.proxy = {
      info: r.info,
      agent,
      dial: { scheme: p.scheme, address: r.address, port: p.port, ...(p.scheme === 'https' && !net.isIP(p.host) ? { servername: p.host } : {}), ...(auth ? { auth } : {}) },
      fetch: ((input2: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        undiciFetch(input2 as never, { ...(init as object), dispatcher: agent } as never) as unknown as Promise<Response>) as typeof fetch,
    };
    this.verified = undefined; // a new proxy has to be checked again
    return r.info;
  }

  clearProxy(): void {
    this.proxy?.agent.close().catch(() => {});
    this.proxy = undefined;
    this.verified = undefined;
  }

  close(): void {
    this.clearProxy();
  }

  /**
   * Is this visitor allowed to send an order right now, as far as the network goes? Returns null when yes, otherwise the reason.
   */
  notReady(): { code: string; message: string } | null {
    if (this.proxy) {
      if (!this.verified) return { code: 'proxy_unchecked', message: 'Press "Check IP" first: HD Chart must see that your proxy really gives a different IP before it sends an order.' };
      return null;
    }
    if (this.o.allowDirect) return null;
    return { code: 'no_proxy', message: 'Add your static-IP proxy first. Brokers accept orders only from the IP you registered, and this server is not that IP.' };
  }

  /** the fetch order calls must use */
  get fetch(): typeof fetch {
    return this.proxy ? this.proxy.fetch : this.direct;
  }

  /** Open a CONNECT tunnel to the IP-echo host through the proxy and report the HTTP status the proxy answered, or why not. */
  private diagnose(): Promise<number | 'refused' | 'unreachable'> {
    const d = this.proxy?.dial;
    if (!d) return Promise.resolve('unreachable');
    let target: URL;
    try {
      target = new URL(this.o.ipEchoUrl);
    } catch {
      return Promise.resolve('unreachable');
    }
    const tport = target.port || (target.protocol === 'https:' ? '443' : '80');
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: number | 'refused' | 'unreachable', sock?: net.Socket): void => {
        if (done) return;
        done = true;
        sock?.destroy();
        resolve(v);
      };
      const mod = d.scheme === 'https' ? https : http;
      const req = mod.request({
        host: d.address,
        port: d.port,
        method: 'CONNECT',
        path: `${target.hostname}:${tport}`,
        headers: { Host: `${target.hostname}:${tport}`, ...(d.auth ? { 'Proxy-Authorization': d.auth } : {}) },
        timeout: this.o.timeoutMs,
        ...(d.servername ? { servername: d.servername } : {}),
      });
      req.on('connect', (res, sock) => finish(res.statusCode ?? 0, sock));
      req.on('response', (res) => {
        res.resume();
        finish(res.statusCode ?? 0);
      });
      req.on('timeout', () => {
        req.destroy();
        finish('unreachable');
      });
      req.on('error', (e: NodeJS.ErrnoException) => finish(e.code === 'ECONNREFUSED' ? 'refused' : 'unreachable'));
      req.end();
    });
  }

  /**
   * Ask an "what is my IP" service which address it sees — once directly and once through the proxy. The proxy must change the IP;
   * if both are the same the orders would leave from this server and the broker would refuse them.
   */
  async checkEgress(): Promise<EgressResult> {
    const ask = async (f: typeof fetch): Promise<{ ip?: string; status?: number }> => {
      try {
        const res = await f(this.o.ipEchoUrl, { signal: AbortSignal.timeout(this.o.timeoutMs), headers: { Accept: 'application/json, text/plain' } });
        if (!res.ok) return { status: res.status };
        const ip = parseEcho(await res.text());
        return ip ? { ip } : {};
      } catch {
        return {};
      }
    };
    const d = await ask(this.direct);
    if (d.ip) this.lastDirect = d.ip;
    const direct = d.ip ?? this.lastDirect;
    if (!this.proxy) {
      if (!this.o.allowDirect) return { ok: false, direct, same: false, message: 'No proxy is set. Add your static-IP proxy first.' };
      if (!direct) return { ok: false, same: false, message: 'Could not find out this server’s public IP just now.' };
      this.verified = { at: this.o.now(), ip: direct };
      return { ok: true, direct, same: false, message: `Orders will leave from this server's own IP ${direct}. Register exactly that IP with your broker.` };
    }
    const p = await ask(this.proxy.fetch);
    if (!p.ip) {
      this.verified = undefined;
      // fetch hides why a tunnel failed; ask the proxy itself so the visitor gets a useful reason (wrong password is the usual one)
      const answer = p.status ?? (await this.diagnose());
      return { ok: false, direct, same: false, message: proxyFailure(answer) };
    }
    if (direct && direct === p.ip) {
      this.verified = undefined;
      return { ok: false, direct, viaProxy: p.ip, same: true, message: 'The proxy did not change your IP, so the broker would see this server instead. Orders are blocked until it does.' };
    }
    this.verified = { at: this.o.now(), ip: p.ip };
    return { ok: true, direct, viaProxy: p.ip, same: false, message: `Your orders will leave from ${p.ip}. Register exactly this IP in your broker's API settings.` };
  }
}

function proxyFailure(answer: number | 'refused' | 'unreachable'): string {
  if (answer === 407) return 'The proxy rejected the username or password.';
  if (answer === 403) return 'The proxy refused the request (HTTP 403). Some plans only allow listed sites, or need your own IP allowed on the proxy first.';
  if (answer === 'refused') return 'Could not connect to the proxy. Check the address and the port.';
  if (answer === 'unreachable') return 'Could not reach your proxy (no answer). Check the address, the port and that the plan is active.';
  if (answer >= 200 && answer < 300) return 'The proxy accepted the connection but the IP check did not complete. Try again in a minute.';
  return `The proxy answered with HTTP ${answer}. Check the plan is active.`;
}

/** The IP out of what the usual echo services answer: {"ip":…}, {"origin":…}, {"query":…} or the bare address. */
export function parseEcho(body: string): string | undefined {
  const t = body.trim().slice(0, 500);
  let cand = t;
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      const v = j.ip ?? j.origin ?? j.query ?? j.address;
      cand = typeof v === 'string' ? v : '';
    } catch {
      return undefined;
    }
  }
  cand = cand.split(',')[0].trim();
  return net.isIP(cand) ? cand : undefined;
}

export const describeNetError = (e: unknown): string => safeText(e, 120);
