// A tiny HTTP proxy for tests: handles CONNECT tunnels and plain absolute-URI requests, optionally demands a username and password,
// and remembers what went through it. It stands in for a student's bought static-IP proxy. It is never started by the hub itself.

import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

export interface FakeProxy {
  port: number;
  /** what the proxy saw: "CONNECT host:port" or "GET http://host/path" */
  seen: string[];
  /** requests rejected for missing / wrong credentials */
  rejected: number;
  close(): Promise<void>;
}

export interface FakeProxyOptions {
  /** listen on this port (default: any free one) */
  port?: number;
  user?: string;
  pass?: string;
  /** rewrite where tunnels / forwarded requests really go (so a test can use made-up host names) */
  route?: (host: string, port: number) => { host: string; port: number };
}

export async function startFakeProxy(o: FakeProxyOptions = {}): Promise<FakeProxy> {
  const want = o.user !== undefined ? `Basic ${Buffer.from(`${o.user}:${o.pass ?? ''}`).toString('base64')}` : undefined;
  const state: FakeProxy = { port: 0, seen: [], rejected: 0, close: async () => {} };
  const sockets = new Set<net.Socket>();
  const route = o.route ?? ((host, port) => ({ host, port }));

  const authOk = (h: string | string[] | undefined): boolean => !want || h === want;

  const server = http.createServer((req, res) => {
    state.seen.push(`${req.method} ${req.url}`);
    if (!authOk(req.headers['proxy-authorization'])) {
      state.rejected++;
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="fake"' }).end();
      return;
    }
    let u: URL;
    try {
      u = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const to = route(u.hostname, Number(u.port || 80));
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    const up = http.request({ host: to.host, port: to.port, method: req.method, path: u.pathname + u.search, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });

  server.on('connect', (req, client, head) => {
    state.seen.push(`CONNECT ${req.url}`);
    if (!authOk(req.headers['proxy-authorization'])) {
      state.rejected++;
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fake"\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const [h, p] = (req.url ?? '').split(':');
    const to = route(h, Number(p || 443));
    const up = net.connect(to.port, to.host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
  });

  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });

  await new Promise<void>((resolve) => server.listen(o.port ?? 0, '127.0.0.1', resolve));
  state.port = (server.address() as AddressInfo).port;
  state.close = () =>
    new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    });
  return state;
}
