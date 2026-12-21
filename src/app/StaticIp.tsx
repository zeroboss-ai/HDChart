// "Static IP for placing orders" — one card, used in the Connect-broker dialog and in the Trade tab's Live setup.
//
// Brokers accept API orders only from the IP address you registered with them, so the visitor picks which IP their orders leave from:
//   DEFAULT IP     — the address the internet sees for this server (looked up by the server, shown here with a copy button). It can carry
//                    orders only when the person running the server switched that on (a shared host's IP is not yours and can change).
//   MY STATIC IP   — a static IP the visitor bought (for example from staticip.in). Its details are filled in here: IP or host, port,
//                    username, password. Orders (and only orders) then go through it, and the server checks that the IP really changed.
// Before a broker is connected there is no server session to talk to, so "My static IP" is saved on this device only and put on the
// server (and checked) right after sign-in — see restoreSavedProxy in ./trade.

import { useEffect, useMemo, useState } from 'preact/hooks';
import { Check, Copy, ExternalLink, Eye, EyeOff, KeyRound, RefreshCw, X } from 'lucide-preact';
import type { DefaultIpInfo, EgressResult, TradeStatus } from '../../shared/protocol';
import { EMPTY_PROXY_FIELDS, proxyFromFields, type ProxyFieldProblems, type ProxyFields } from '../data/staticIp';
import { maskProxy } from '../data/tradeApi';
import { toast } from './store';
import { errText, proxyStore, refreshTradeStatus, tradeApi } from './trade';

/** where people buy one; shown as a plain link, nothing is sent there and HD Chart has no tie to any provider */
export const STATIC_IP_SHOP = 'https://staticip.in';

function CopyBtn({ value, what, testid }: { value: string; what: string; testid: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      class="ibtn"
      type="button"
      data-testid={testid}
      aria-label={`Copy ${what}`}
      title={`Copy ${what}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast('Could not copy', 'Your browser blocked clipboard access. Select the IP and copy it by hand.', 'warn');
        }
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

type Busy = '' | 'save' | 'check' | 'clear' | 'default' | 'saved';
type Choice = 'default' | 'own';

export function StaticIpCard({ st, signedIn }: { st: TradeStatus | null; signedIn?: boolean }) {
  const connected = !!st || !!signedIn;
  /** the server will take a proxy and send orders (the operator's switch is on and this broker is supported) */
  const full = !!st && st.enabled && st.supported;
  const uid = useMemo(() => `sip${Math.random().toString(36).slice(2, 7)}`, []);

  const [savedVer, setSavedVer] = useState(0);
  const saved = useMemo(() => proxyStore.load(), [savedVer]);
  const [choice, setChoice] = useState<Choice>(() => (st?.proxy || proxyStore.load() ? 'own' : 'default'));

  // default IP (asked of the server, which asks an IP-echo service; needs a broker sign-in, not the trading switch)
  const [dip, setDip] = useState<DefaultIpInfo | null>(null);
  const [dipBusy, setDipBusy] = useState(false);
  const [dipErr, setDipErr] = useState('');
  const loadDefault = async (): Promise<void> => {
    setDipBusy(true);
    setDipErr('');
    try {
      setDip(await tradeApi.defaultIp());
    } catch (e) {
      setDipErr(errText(e));
    } finally {
      setDipBusy(false);
    }
  };
  useEffect(() => {
    if (connected) void loadDefault();
    else setDip(null);
  }, [connected]);

  // the form
  const [f, setF] = useState<ProxyFields>(EMPTY_PROXY_FIELDS);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [editing, setEditing] = useState(false);
  const [problems, setProblems] = useState<ProxyFieldProblems>({});
  const [busy, setBusy] = useState<Busy>('');
  const [err, setErr] = useState('');
  const [egress, setEgress] = useState<EgressResult | null>(null);
  const set = (k: keyof ProxyFields, v: string): void => setF((cur) => ({ ...cur, [k]: v }) as ProxyFields);

  const run = async (what: Busy, job: () => Promise<void>): Promise<void> => {
    setBusy(what);
    setErr('');
    try {
      await job();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy('');
      if (connected) void refreshTradeStatus();
    }
  };
  const checkIp = async (): Promise<void> => setEgress(await tradeApi.checkIp());
  const resetForm = (): void => {
    setF(EMPTY_PROXY_FIELDS);
    setText('');
    setShow(false);
    setProblems({});
  };

  /** the address typed in the boxes (or pasted), or null after showing what is wrong with it */
  const address = (): string | null => {
    if (paste) {
      const t = text.trim();
      if (!t) {
        setErr('Paste the proxy address first.');
        return null;
      }
      return t;
    }
    const r = proxyFromFields(f);
    if ('problems' in r) {
      setProblems(r.problems);
      return null;
    }
    setProblems({});
    return r.url;
  };

  const save = (): void =>
    void run('save', async () => {
      const url = address();
      if (!url) return;
      if (!full) {
        // no server session yet (or orders are off): keep it on this device; it is applied and checked right after sign-in
        if (!proxyStore.persistent || !proxyStore.save(url)) throw new Error('This browser is not keeping data for this site (private window or storage blocked), so the address cannot be saved. Fill it in again after you connect.');
        setSavedVer((v) => v + 1);
        setEditing(false);
        resetForm();
        return;
      }
      await tradeApi.setProxy(url);
      if (remember) proxyStore.save(url);
      else proxyStore.forget();
      setSavedVer((v) => v + 1);
      setEditing(false);
      resetForm();
      setEgress(null);
      await checkIp(); // go straight to the IP check: that is what the visitor wants to know
    });

  const useSaved = (): void =>
    void run('saved', async () => {
      const s = proxyStore.load();
      if (!s) return;
      await tradeApi.setProxy(s);
      setEgress(null);
      await checkIp();
    });

  const removeOwn = (): void =>
    void run('clear', async () => {
      if (st?.proxy) await tradeApi.clearProxy();
      proxyStore.forget();
      setSavedVer((v) => v + 1);
      setEgress(null);
      setEditing(false);
    });

  const useDefault = (): void =>
    void run('default', async () => {
      if (st?.proxy) await tradeApi.clearProxy();
      proxyStore.forget(); // so a later visit does not put the old proxy back
      setSavedVer((v) => v + 1);
      setEgress(null);
      await checkIp();
    });

  const proxyReady = full && !!st?.proxy && st.networkReady;
  const usingDefault = full && !st?.proxy && !!st?.networkReady;
  const showForm = full ? !st?.proxy || editing : !saved || editing;
  const field = (k: keyof ProxyFieldProblems): string | undefined => problems[k];

  return (
    <div class="sip" data-testid="static-ip">
      <div class="sip-choices" role="radiogroup" aria-label="Which IP should your orders leave from?">
        <button type="button" role="radio" class="sip-choice" aria-checked={choice === 'default'} data-testid="sip-choice-default" onClick={() => setChoice('default')}>
          <b>Default IP</b>
          <span>The IP the internet sees for this server</span>
        </button>
        <button type="button" role="radio" class="sip-choice" aria-checked={choice === 'own'} data-testid="sip-choice-own" onClick={() => setChoice('own')}>
          <b>My static IP</b>
          <span>One you bought — fill it in</span>
        </button>
      </div>

      {choice === 'default' ? (
        <div class="sip-pane" data-testid="sip-pane-default">
          {!connected ? (
            <div class="muted small" data-testid="sip-default-wait">Connect your broker first — then this shows the IP the internet sees for this server.</div>
          ) : dip?.ip ? (
            <div class="sip-ipbox">
              <span class="muted small">Default IP</span>
              <b class="sip-ip" data-testid="sip-default-ip">{dip.ip}</b>
              <CopyBtn value={dip.ip} what="the default IP" testid="sip-copy-default" />
              <button type="button" class="ibtn" aria-label="Look the default IP up again" title="Look it up again" data-testid="sip-default-refresh" disabled={dipBusy} onClick={() => void loadDefault()}>
                <RefreshCw size={14} />
              </button>
            </div>
          ) : (
            <div class="muted small" data-testid="sip-default-wait">
              {dipBusy ? 'Looking up this server’s IP…' : dipErr || dip?.message || 'Could not find out this server’s IP just now.'}{' '}
              {!dipBusy ? (
                <button type="button" class="sip-link" onClick={() => void loadDefault()}>
                  Try again
                </button>
              ) : null}
            </div>
          )}
          {dip?.ip ? (
            <div class={`small ${dip.allowed ? 'muted' : 'sip-warn'}`} data-testid="sip-default-msg">
              {dip.message}
            </div>
          ) : null}

          {usingDefault ? (
            <div class="trade-ip" data-testid="trade-ip-default">
              Orders are set to leave from the default IP{dip?.ip ? <> <b>{dip.ip}</b></> : ''}. Register exactly that IP with your broker.
            </div>
          ) : null}
          {full ? (
            <div class="trade-row wrap">
              <button type="button" class="btn primary" data-testid="sip-use-default" disabled={busy !== '' || !st?.allowDirect || usingDefault} onClick={useDefault}>
                {busy === 'default' ? 'Checking…' : usingDefault ? 'Using the default IP' : 'Use default IP'}
              </button>
              {!st?.allowDirect ? (
                <button type="button" class="btn" data-testid="sip-to-own" onClick={() => setChoice('own')}>
                  Use my own static IP
                </button>
              ) : null}
            </div>
          ) : connected ? (
            <div class="muted small" data-testid="sip-orders-off">
              {st && !st.enabled
                ? 'The person running this server has not switched on real orders, so no IP can be used for them yet. Paper trading still works.'
                : st && !st.supported
                  ? 'Real orders are not available for your broker yet.'
                  : 'Reading what this server allows…'}
            </div>
          ) : null}
        </div>
      ) : (
        <div class="sip-pane" data-testid="sip-pane-own">
          {full && st?.proxy ? (
            <div class="sip-current">
              {proxyReady && st.proxy.ip ? (
                <div class="trade-ip sip-ipline" data-testid="trade-ip">
                  <span>
                    Your orders leave from <b>{st.proxy.ip}</b>. Register exactly this IP in your broker's API settings.
                  </span>
                  <CopyBtn value={st.proxy.ip} what="your static IP" testid="sip-copy-own" />
                </div>
              ) : (
                <div class="muted small">
                  Proxy <b>{st.proxy.host}</b> is set but its IP has not been checked yet. Press “Check IP” — orders stay blocked until it passes.
                </div>
              )}
              <div class="trade-row wrap">
                <button type="button" class="btn" data-testid="trade-proxy-check" disabled={busy !== ''} onClick={() => void run('check', checkIp)}>
                  <RefreshCw size={14} /> {busy === 'check' ? 'Checking…' : 'Check IP'}
                </button>
                <button type="button" class="btn" data-testid="sip-change" disabled={busy !== ''} onClick={() => setEditing(!editing)}>
                  {editing ? 'Keep this one' : 'Change'}
                </button>
                <button type="button" class="btn danger" data-testid="trade-proxy-clear" disabled={busy !== ''} onClick={removeOwn}>
                  <X size={14} /> Remove
                </button>
              </div>
            </div>
          ) : null}

          {!full && saved && !editing ? (
            <div class="sip-current">
              <div class="trade-ip" data-testid="sip-saved">
                Saved on this device: <b>{maskProxy(saved)}</b> (login hidden).{' '}
                {connected ? 'It is used when this server allows real orders.' : 'It is put on the server and its IP checked right after you connect.'}
              </div>
              <div class="trade-row wrap">
                <button type="button" class="btn" data-testid="sip-change" onClick={() => setEditing(true)}>
                  Change
                </button>
                <button type="button" class="btn danger" data-testid="sip-forget" disabled={busy !== ''} onClick={removeOwn}>
                  <X size={14} /> Remove
                </button>
              </div>
            </div>
          ) : null}

          {showForm ? (
            <div class="sip-form" data-testid="sip-form">
              <div class="muted small">
                Buy a static IP from a provider such as{' '}
                <a href={STATIC_IP_SHOP} target="_blank" rel="noopener noreferrer" data-testid="sip-shop-link">
                  staticip.in <ExternalLink size={11} />
                </a>
                , then fill in what it gives you. Only your orders use it.
              </div>

              {paste ? (
                <div class="trade-row">
                  <input
                    class="input"
                    data-testid="trade-proxy-input"
                    type={(show ? 'text' : 'password') as 'text'}
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck={false}
                    placeholder="http://user:password@host:port"
                    aria-label="Static IP proxy address"
                    value={text}
                    onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
                  />
                  <button type="button" class="ibtn" aria-label={show ? 'Hide the proxy address' : 'Show the proxy address'} onClick={() => setShow(!show)}>
                    {show ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              ) : (
                <div class="sip-grid">
                  <div class="field f-host">
                    <label for={`${uid}-host`}>IP or host</label>
                    <input id={`${uid}-host`} class="input" data-testid="sip-host" inputMode="text" autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="103.21.44.9" value={f.host} aria-invalid={!!field('host')} onInput={(e) => set('host', (e.currentTarget as HTMLInputElement).value)} />
                    {field('host') ? <span class="sip-problem" data-testid="sip-err-host">{field('host')}</span> : null}
                  </div>
                  <div class="field f-port">
                    <label for={`${uid}-port`}>Port</label>
                    <input id={`${uid}-port`} class="input" data-testid="sip-port" inputMode="numeric" autocomplete="off" placeholder="3128" maxLength={5} value={f.port} aria-invalid={!!field('port')} onInput={(e) => set('port', (e.currentTarget as HTMLInputElement).value)} />
                    {field('port') ? <span class="sip-problem" data-testid="sip-err-port">{field('port')}</span> : null}
                  </div>
                  <div class="field f-user">
                    <label for={`${uid}-user`}>Username</label>
                    <input id={`${uid}-user`} class="input" data-testid="sip-user" autocomplete="off" autocapitalize="off" spellcheck={false} value={f.user} aria-invalid={!!field('user')} onInput={(e) => set('user', (e.currentTarget as HTMLInputElement).value)} />
                    {field('user') ? <span class="sip-problem" data-testid="sip-err-user">{field('user')}</span> : null}
                  </div>
                  <div class="field f-pass">
                    <label for={`${uid}-pass`}>Password</label>
                    <div class="sip-pw">
                      <input id={`${uid}-pass`} class="input" data-testid="sip-pass" type={(show ? 'text' : 'password') as 'text'} autocomplete="new-password" autocapitalize="off" spellcheck={false} value={f.pass} onInput={(e) => set('pass', (e.currentTarget as HTMLInputElement).value)} />
                      <button type="button" class="ibtn" aria-label={show ? 'Hide the password' : 'Show the password'} onClick={() => setShow(!show)}>
                        {show ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </div>
                  <label class="check small f-https">
                    <input type="checkbox" data-testid="sip-https" checked={f.scheme === 'https'} onChange={() => set('scheme', f.scheme === 'https' ? 'http' : 'https')} />
                    My provider says this is an HTTPS proxy (most are plain HTTP)
                  </label>
                </div>
              )}

              <button type="button" class="sip-link" data-testid="sip-paste-toggle" onClick={() => { setPaste(!paste); setProblems({}); setErr(''); }}>
                {paste ? 'Fill in the boxes instead' : 'Paste the full address instead'}
              </button>

              {full ? (
                <label class="check small">
                  <input type="checkbox" checked={remember} onChange={() => setRemember(!remember)} />
                  Remember on this device
                </label>
              ) : !proxyStore.persistent ? (
                <div class="sip-warn small">This browser is not keeping data for this site, so the address cannot be saved before you connect.</div>
              ) : null}
              <div class="muted small">
                {full
                  ? 'Sent to this server over HTTPS to route your orders and kept in its memory only. A copy is kept in this browser’s storage if you tick the box — anyone who can use this browser profile could read it.'
                  : 'Kept in this browser’s own storage until you connect, then sent to the server over HTTPS to route your orders. Anyone who can use this browser profile could read it.'}
              </div>

              <div class="trade-row wrap">
                <button type="button" class="btn primary" data-testid="trade-proxy-save" disabled={busy !== '' || (paste ? !text.trim() : false)} onClick={save}>
                  <KeyRound size={14} /> {busy === 'save' ? (full ? 'Checking…' : 'Saving…') : full ? 'Save & check IP' : 'Save on this device'}
                </button>
                {full && !st?.proxy && saved ? (
                  <button type="button" class="btn" data-testid="sip-use-saved" disabled={busy !== ''} onClick={useSaved}>
                    Use saved ({maskProxy(saved)})
                  </button>
                ) : null}
                {editing ? (
                  <button type="button" class="btn" onClick={() => { setEditing(false); resetForm(); }}>
                    Cancel
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <details class="sip-how" data-testid="sip-how">
            <summary>How do I get a static IP?</summary>
            <ol class="steps">
              <li>
                Buy one from a provider such as <a href={STATIC_IP_SHOP} target="_blank" rel="noopener noreferrer">staticip.in ↗</a>. Choose IPv4 unless your broker says it accepts IPv6.
              </li>
              <li>You need an <b>HTTP or HTTPS proxy</b> on that IP: the provider should give you an IP or host, a port and usually a username and password. Put them in the boxes above.</li>
              <li>Press <b>Save & check IP</b>. HD Chart asks the internet which IP your orders will leave from and refuses to continue if it is the same as this server’s.</li>
              <li>Register that exact IP in your broker’s API / developer settings. Brokers accept API orders only from the IP you registered.</li>
              <li>If the provider gives you a server (a VPS) instead of a proxy, run the HD Chart hub on it and use the <b>Default IP</b> — the hub must be started with <code>TRADE_ALLOW_DIRECT=1</code>.</li>
            </ol>
            <div class="muted small">HD Chart does not sell static IPs and has no tie to any provider. Check what a plan actually includes before you buy.</div>
          </details>
        </div>
      )}

      {egress ? (
        <div class={egress.ok ? 'muted small' : 'trade-result bad'} role="status" data-testid="trade-egress">
          {egress.ok ? 'IP check passed.' : egress.message}
          {egress.direct || egress.viaProxy ? (
            <div class="muted small">
              {egress.direct ? `This server: ${egress.direct}. ` : ''}
              {egress.viaProxy ? `Through your proxy: ${egress.viaProxy}.` : ''}
            </div>
          ) : null}
        </div>
      ) : null}
      {err ? (
        <div class="trade-result bad" role="alert" data-testid="trade-proxy-error">
          {err}
        </div>
      ) : null}
    </div>
  );
}
