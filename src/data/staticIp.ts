// The "My static IP" form: a student buys a static IP (an HTTP/HTTPS proxy) and gets four things — an IP or host, a port, a username and a
// password. This turns those four boxes into the one proxy address the hub takes, and says plainly what is wrong with a box.
// Pure: no network, no storage. The hub re-checks everything (it is the one that decides what it will connect to).

export interface ProxyFields {
  scheme: 'http' | 'https';
  host: string;
  port: string;
  user: string;
  pass: string;
}

export type ProxyFieldProblems = Partial<Record<'host' | 'port' | 'user', string>>;

export const EMPTY_PROXY_FIELDS: ProxyFields = { scheme: 'http', host: '', port: '', user: '', pass: '' };

/** the same limit the hub enforces on a proxy address */
export const MAX_PROXY_LEN = 300;

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const HOST_V6 = /^\[[0-9A-Fa-f:.]+\]$/;

/** What was typed in the boxes, as "http://user:password@host:port" — or what is wrong, box by box. Nothing is sent from here. */
export function proxyFromFields(f: ProxyFields): { url: string } | { problems: ProxyFieldProblems } {
  const problems: ProxyFieldProblems = {};
  const host = f.host.trim();
  const port = f.port.trim();
  const user = f.user.trim();

  if (!host) problems.host = 'Enter the IP or host you were given.';
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host) || host.includes('/') || host.includes('@')) problems.host = 'Only the IP or host goes here — no http://, no path, no login.';
  else if (/^[^[\]]*:\d+$/.test(host)) problems.host = 'Only the IP or host goes here. The port goes in the next box.';
  else if (host.length > 253 || !(HOST.test(host) || HOST_V6.test(host))) problems.host = 'That does not look like an IP or host name (letters, digits, dots and dashes only).';

  if (!port) problems.port = 'Enter the port.';
  else if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) problems.port = 'The port is a number from 1 to 65535.';

  if (!user && f.pass) problems.user = 'Enter the username too, or clear the password.';

  if (Object.keys(problems).length) return { problems };

  const login = user ? `${encodeURIComponent(user)}:${encodeURIComponent(f.pass)}@` : '';
  const url = `${f.scheme}://${login}${host}:${Number(port)}`;
  if (url.length > MAX_PROXY_LEN) return { problems: { host: 'That address is too long for HD Chart (300 characters at most).' } };
  return { url };
}
