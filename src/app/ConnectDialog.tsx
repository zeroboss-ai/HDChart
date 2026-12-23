// "Connect your broker" — live Indian market data through the visitor's OWN broker account.
//
// The form is built from what the hub says each broker needs (API key, mobile, UCC, MPIN, TOTP …), so a new broker appears here
// without changing this file. Details can be remembered on THIS device only (browser storage), optionally locked with a passphrase,
// so the next visit signs in by itself. Every field says plainly whether it stays in the browser or is sent to the server.

import { useEffect, useMemo, useState } from 'preact/hooks';
import { Eye, EyeOff, Lock, ShieldCheck, Trash2, TriangleAlert } from 'lucide-preact';
import type { BrokerInfo, FieldSpec, SessionInfo } from '@shared/protocol';
import { WrongPassphrase, MIN_PASSPHRASE } from '../data/brokerStore';
import { ConnectError, FormError, validateForm, type FormProblem } from '../data/connect';
import { isTotpCode, isTotpSecret, secondsLeft, totpCode } from '../data/totp';
import type { PersonalState } from '../data/personal';
import type { SavedAccountSummary } from '../data/savedAccounts';
import { data, dialog, toast, useProviderStatus } from './store';
import { StaticIpCard } from './StaticIp';
import { refreshTradeStatus, syncConnectedAccounts, tradeStatus, tradeStatusNote } from './trade';
import { Dialog, FeedBadge } from './ui';

/** re-render whenever any of these sources change */
function useRefresh(...subs: Array<(cb: () => void) => () => void>): void {
  const [, setN] = useState(0);
  useEffect(() => {
    const offs = subs.map((s) => s(() => setN((n) => n + 1)));
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

const istTime = (ms: number): string => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "Today's code" shown next to an authenticator-secret field, computed in this browser */
function CodePreview({ secret }: { secret: string }) {
  const [now, setNow] = useState(() => Date.now());
  const [code, setCode] = useState('');
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    let live = true;
    totpCode(secret, now)
      .then((c) => live && setCode(c))
      .catch(() => live && setCode(''));
    return () => {
      live = false;
    };
  }, [secret, Math.floor(now / 30000)]);
  if (!code) return null;
  return (
    <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
      Code right now: <b style="font-family:var(--font-num);color:var(--text)">{code.slice(0, 3)} {code.slice(3)}</b> · changes in {secondsLeft(now)} s. Compare it with your authenticator app; if they differ, the secret was copied wrongly.
    </span>
  );
}

function FieldRow({
  f,
  value,
  onChange,
  show,
  problem,
  totpMode,
  onTotpMode,
}: {
  f: FieldSpec;
  value: string;
  onChange: (v: string) => void;
  show: boolean;
  problem?: string;
  totpMode?: 'daily' | 'auto';
  onTotpMode?: (m: 'daily' | 'auto') => void;
}) {
  const isTotp = f.kind === 'totp';
  const mode = totpMode ?? 'daily';
  const hidden = (f.kind === 'secret' || (isTotp && mode === 'auto')) && !show;
  const trimmed = value.trim();
  const placeholder = isTotp ? (mode === 'daily' ? 'Enter 6-digit code (e.g. 123456)' : 'Paste authenticator secret key (Base32)') : f.placeholder;
  const label = isTotp ? (mode === 'daily' ? '6-digit TOTP (today only)' : 'Authenticator secret (auto daily)') : f.label;
  return (
    <div class="field">
      <label>
        {label}
        {f.required ? '' : ' (optional)'}
        <span class={`ftag ${isTotp && mode === 'auto' ? 'local' : f.stays === 'browser' ? 'local' : 'sent'}`}>
          {isTotp ? (mode === 'auto' ? 'stays on this device' : 'one-time · 1 day') : f.stays === 'browser' ? 'stays on this device' : 'sent to the server'}
        </span>
      </label>
      {isTotp && onTotpMode ? (
        <div class="seg sm totp-seg" role="tablist" aria-label="Login method">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'daily'}
            class={mode === 'daily' ? 'on' : ''}
            data-testid="totp-mode-daily"
            onClick={() => onTotpMode('daily')}
          >
            6-digit TOTP (1 day)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'auto'}
            class={mode === 'auto' ? 'on' : ''}
            data-testid="totp-mode-auto"
            onClick={() => onTotpMode('auto')}
          >
            Authenticator secret (auto daily)
          </button>
        </div>
      ) : null}
      <input
        class="input"
        type={(hidden ? 'password' : 'text') as 'text'}
        inputMode={isTotp ? (mode === 'daily' ? 'numeric' : 'text') : f.inputMode ?? 'text'}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        placeholder={placeholder}
        maxLength={isTotp && mode === 'daily' ? 6 : f.maxLen ?? 4096}
        value={value}
        data-testid={isTotp ? 'connect-totp-input' : undefined}
        onInput={(e) => onChange((e.currentTarget as HTMLInputElement).value)}
      />
      {isTotp ? (
        mode === 'daily' ? (
          <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
            Logs in for today only (until next morning). Tomorrow, enter a fresh 6-digit TOTP. This code is never saved.
          </span>
        ) : (
          <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
            Paste the Base32 secret from your authenticator setup — it stays in this browser and logs in automatically every day.
          </span>
        )
      ) : (
        <span class="muted" style="font-size:calc(12px * var(--ts, 1))">{f.help}</span>
      )}
      {isTotp && mode === 'auto' && trimmed && !isTotpCode(trimmed) && isTotpSecret(trimmed) ? <CodePreview secret={trimmed} /> : null}
      {isTotp && isTotpCode(trimmed) && mode === 'auto' ? <span class="muted" style="font-size:calc(12px * var(--ts, 1))">That looks like a 6-digit code — switch to “6-digit TOTP (1 day)” above, or paste your long secret key to auto-login daily.</span> : null}
      {problem ? <span class="down" style="font-size:calc(13px * var(--ts, 1))">{problem}</span> : null}
    </div>
  );
}

function phaseNote(st: PersonalState, name: string): { text: string; bad: boolean } | null {
  switch (st.phase) {
    case 'rejected':
      return { text: `${name} refused the saved details last time. They will not be retried automatically (that could lock your account) — check them below and press Connect.`, bad: true };
    case 'needs_code':
      return { text: `Your saved ${name} details need a fresh authenticator code — type it below and press Connect. Pasting the authenticator secret instead lets later visits sign in by themselves.`, bad: false };
    case 'failed':
      return st.message ? { text: st.message, bad: true } : null;
    default:
      return null;
  }
}

export function ConnectDialog() {
  const client = data.india.client;
  const personal = data.personal;
  const vault = personal.vault;
  const savedStore = personal.savedAccounts;
  const status = useProviderStatus(data.india);
  useRefresh((cb) => client.onChange(cb), (cb) => personal.onChange(cb), (cb) => vault.onChange(cb), (cb) => savedStore.onChange(cb));

  const [session, setSession] = useState<SessionInfo | null>(client.session);
  const [loaded, setLoaded] = useState(false);
  const [catalog, setCatalog] = useState<BrokerInfo[] | null>(null);
  const [catalogErr, setCatalogErr] = useState('');
  const [sel, setSel] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [alias, setAlias] = useState('');
  const [totpMode, setTotpMode] = useState<'daily' | 'auto'>('daily');
  const [rowTotp, setRowTotp] = useState<Record<string, string>>({});
  const [rowPass, setRowPass] = useState<Record<string, string>>({});
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(vault.persistent);
  const [lock, setLock] = useState(false);
  const [pass, setPass] = useState('');
  const [unlockPass, setUnlockPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [err, setErr] = useState('');
  const [unlockErr, setUnlockErr] = useState('');
  const [code, setCode] = useState('');
  const [codeErr, setCodeErr] = useState('');

  // session + broker list
  useEffect(() => {
    let live = true;
    void client.refreshSession().then((s) => {
      if (!live) return;
      setSession(s);
      setLoaded(true);
    });
    personal
      .catalogue()
      .then((c) => live && setCatalog(c))
      .catch((e) => live && setCatalogErr(e instanceof Error ? e.message : 'Could not load the broker list.'));
    return () => {
      live = false;
    };
  }, [client, personal]);

  const live = client.session ?? session;
  const connected = live?.connected;
  const accounts = live?.accounts && live.accounts.length > 0 ? live.accounts : connected ? [connected] : [];
  // the Static IP card: open once a broker is connected (that is when the default IP can be shown), and read what the server allows
  const [sipOpen, setSipOpen] = useState(false);
  useEffect(() => {
    if (!connected) return;
    setSipOpen(true);
    void refreshTradeStatus();
  }, [connected?.id, connected?.broker]);
  const info = useMemo(() => catalog?.find((b) => b.id === sel), [catalog, sel]);

  // first selection: the broker used last, else the connected one, else the first on offer
  useEffect(() => {
    if (!catalog || catalog.length === 0 || sel) return;
    const want = [personal.state.broker, vault.last(), connected?.broker].find((id) => id && catalog.some((b) => b.id === id));
    setSel((cur) => cur || (want ?? catalog[0].id)); // never override a choice made while this effect was waiting to run
  }, [catalog, sel]);

  // choosing a broker: start from what is saved on this device for it (if readable without a passphrase)
  const savedHere = !!sel && vault.has(sel);
  const readable = !!sel && vault.isReadable(sel);
  const locked = savedHere && !readable;
  useEffect(() => {
    if (!sel) return;
    setErr('');
    setSubmitted(false);
    setUnlockErr('');
    setValues({});
    setTotpMode('daily');
    setLock(vault.isEncrypted(sel));
    if (vault.has(sel) && vault.isReadable(sel)) {
      let live = true;
      void vault.open(sel).then((v) => {
        if (!live || !v) return;
        setValues(v);
        const tf = catalog?.find((b) => b.id === sel)?.fields.find((f) => f.kind === 'totp');
        if (tf && v[tf.key] && isTotpSecret(v[tf.key])) setTotpMode('auto');
      });
      return () => {
        live = false;
      };
    }
  }, [sel, catalog]);

  const problems: FormProblem[] = info && submitted ? validateForm(info, values) : [];
  const problemOf = (k: string) => problems.find((p) => p.key === k)?.message;
  const phase = info ? phaseNote(personal.state.broker === info.id ? personal.state : { phase: vault.summary().find((s) => s.broker === info.id)?.rejectedAt !== undefined ? 'rejected' : 'idle' }, info.name) : null;

  const close = () => (dialog.value = null);

  const done = async () => {
    const s = await client.refreshSession();
    setSession(s);
    syncConnectedAccounts(s);
  };

  const connect = async () => {
    if (!info) return;
    setSubmitted(true);
    setErr('');
    if (validateForm(info, values).length > 0) return;
    setBusy(true);
    try {
      const r = await personal.signIn(info, values, {
        remember,
        passphrase: remember && lock ? pass : undefined,
        alias: alias.trim() || undefined,
        ...(info.fields.some((f) => f.kind === 'totp') ? { loginMode: totpMode } : {}),
      });
      await done();
      const total = client.session?.accounts?.length ?? 1;
      const modeText = r.connected.loginMode === 'daily' ? 'connected for today (TOTP)' : r.connected.loginMode === 'auto' ? 'auto-login daily enabled' : '';
      toast(`Connected to ${r.connected.label}`, [total > 1 ? `${total} broker accounts active` : '', modeText || r.connected.feedNote || ''].filter(Boolean).join(' · '));
      setAlias('');
      if (remember && r.saved === false) toast('Could not save on this device', 'The browser refused to keep the details (private window or storage blocked). You will need to enter them again next time.', 'warn');
      else if (remember && r.saved && !r.reusable) toast('Saved for faster morning login', 'Your 6-digit TOTP is valid for today only — tomorrow enter a fresh 6-digit code. Use “Authenticator secret (auto daily)” to sign in automatically.', 'info', 9000);
      close();
    } catch (e) {
      if (e instanceof FormError) {
        setSubmitted(true);
        if (e.problems.some((p) => p.key === 'passphrase')) setErr(e.problems.find((p) => p.key === 'passphrase')!.message);
      } else if (e instanceof ConnectError) setErr(e.message);
      else setErr(e instanceof Error ? e.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const unlockSaved = async () => {
    if (!sel || !unlockPass) return;
    setBusy(true);
    setUnlockErr('');
    try {
      await personal.unlock(unlockPass, sel);
      await done();
      const v = await vault.open(sel);
      if (v) setValues(v);
      if (client.session?.connected) {
        toast(`Connected to ${client.session.connected.name}`);
        close();
      }
    } catch (e) {
      setUnlockErr(e instanceof WrongPassphrase ? 'That passphrase did not open the saved details.' : e instanceof Error ? e.message : 'Could not sign in.');
      if (!(e instanceof WrongPassphrase)) {
        const v = await vault.open(sel).catch(() => null); // the passphrase was right: show the details so they can be fixed
        if (v) setValues(v);
      }
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (accountId?: string, label?: string) => {
    setBusy(true);
    await personal.signOut(accountId);
    await done();
    setBusy(false);
    toast(label ? `Disconnected ${label}` : 'Disconnected', 'Your saved details are still on this device.');
  };

  const makePrimary = async (accountId: string, label: string) => {
    setBusy(true);
    try {
      await personal.setActive(accountId);
      await done();
      toast('Chart feed switched', `Now streaming live data from ${label}.`);
    } catch (e) {
      toast('Could not switch feed', e instanceof Error ? e.message : 'Try again.', 'warn');
    } finally {
      setBusy(false);
    }
  };

  const forget = () => {
    if (!sel) return;
    personal.forget(sel);
    setValues({});
    setLock(false);
    setPass('');
    toast('Saved details removed from this device');
  };

  const savedList: SavedAccountSummary[] = savedStore.list();

  const loadSavedIntoForm = async (p: SavedAccountSummary) => {
    const lockedRow = savedStore.isEncrypted(p.id) && !savedStore.isReadable(p.id);
    try {
      const f = await savedStore.open(p.id, lockedRow ? rowPass[p.id] : undefined);
      if (!f) return;
      setSel(p.broker);
      setValues(f);
      setAlias(p.alias ?? '');
      setTotpMode(p.loginMode);
      setErr('');
      setRowErr((cur) => ({ ...cur, [p.id]: '' }));
    } catch (e) {
      setRowErr((cur) => ({ ...cur, [p.id]: e instanceof WrongPassphrase ? 'Wrong passphrase.' : e instanceof Error ? e.message : 'Enter passphrase first.' }));
    }
  };

  const quickLoginSaved = async (p: SavedAccountSummary) => {
    const bInfo = catalog?.find((b) => b.id === p.broker);
    if (!bInfo) return;
    const lockedRow = savedStore.isEncrypted(p.id) && !savedStore.isReadable(p.id);
    if (lockedRow && !rowPass[p.id]) {
      setRowErr((cur) => ({ ...cur, [p.id]: 'Enter passphrase first.' }));
      return;
    }
    setRowErr((cur) => ({ ...cur, [p.id]: '' }));
    let savedFields: Record<string, string> | null;
    try {
      savedFields = await savedStore.open(p.id, lockedRow ? rowPass[p.id] : undefined);
    } catch (e) {
      setRowErr((cur) => ({ ...cur, [p.id]: e instanceof WrongPassphrase ? 'Wrong passphrase.' : e instanceof Error ? e.message : 'Could not open saved details.' }));
      return;
    }
    if (!savedFields) return;
    const tf = bInfo.fields.find((f) => f.kind === 'totp');
    const codeVal = (rowTotp[p.id] ?? '').trim();
    const merged: Record<string, string> = { ...savedFields };
    const useDaily = p.loginMode === 'daily' || (tf && isTotpCode(codeVal));
    if (tf && useDaily) {
      if (!isTotpCode(codeVal)) {
        setRowErr((cur) => ({ ...cur, [p.id]: 'Enter today’s 6-digit TOTP code.' }));
        return;
      }
      merged[tf.key] = codeVal;
    }
    setBusy(true);
    try {
      const r = await personal.signIn(bInfo, merged, {
        remember: true,
        alias: p.alias,
        loginMode: useDaily ? 'daily' : 'auto',
      });
      await done();
      setRowTotp((cur) => ({ ...cur, [p.id]: '' }));
      setRowPass((cur) => ({ ...cur, [p.id]: '' }));
      const total = client.session?.accounts?.length ?? 1;
      toast(`Connected to ${r.connected.label}`, total > 1 ? `${total} broker accounts active` : useDaily ? 'Connected for today (TOTP)' : 'Auto-login daily enabled');
    } catch (e) {
      setRowErr((cur) => ({ ...cur, [p.id]: e instanceof Error ? e.message : 'Sign-in failed.' }));
    } finally {
      setBusy(false);
    }
  };

  const forgetSavedProfile = (p: SavedAccountSummary) => {
    savedStore.forget(p.id);
    toast(`Removed ${p.label} from saved accounts`);
  };

  const unlockOwner = async () => {
    setBusy(true);
    setCodeErr('');
    const ok = await client.unlock(code.trim());
    setBusy(false);
    if (ok) {
      await done();
      toast('Indian feed unlocked');
      close();
    } else setCodeErr('That code was not accepted.');
  };

  const personalOn = !!live?.personalLogin;
  const sip = personalOn ? (
    <details class="sip-fold" open={sipOpen} onToggle={(e) => setSipOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid="connect-static-ip">
      <summary>
        <ShieldCheck size={14} /> <b>Static IP for placing orders</b> <span class="muted">— optional</span>
      </summary>
      <StaticIpCard st={tradeStatus.value} signedIn={!!connected && tradeStatusNote.value !== 'not_connected'} />
    </details>
  ) : null;

  return (
    <Dialog title="Indian market feed" onClose={close}>
      <div class="dialog-body" style="display:flex;flex-direction:column;gap:12px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <FeedBadge status={status} />
          <span class="muted">{status?.detail}</span>
        </div>

        {!loaded ? (
          <div class="spinner" />
        ) : !live ? (
          <>
            <p style="margin:0">
              Live NSE / BSE prices need the <b>HD Chart feed hub</b> — a small Node server that signs in to your broker for you (browsers can't talk to a broker's live stream directly).
            </p>
            <p class="muted" style="margin:0">
              It isn't reachable from this page. Start it with <code>npm run start</code> (see README → “Indian market data”), or open the app from the hub's own address. Crypto and the Demo feed work without it.
            </p>
          </>
        ) : (
          <>
            {live.mock ? <div class="note-box" style="margin:0">The hub is running its built-in MOCK broker — prices are simulated, never real.</div> : null}

            {live.public && !connected ? (
              <div class="note-box" style="margin:0">
                <TriangleAlert size={14} />
                <span>
                  {live.source === 'public' ? 'Right now you are seeing ' : 'Without a broker you would see '}
                  <b>free, delayed prices</b> — NSE/BSE about 15 minutes behind, from {live.public.name}'s <b>unofficial</b> web service (no contract, can change or stop any time, personal use only). It is <b>not live</b> and not exchange-licensed. Connect your own broker below for live prices.
                </span>
              </div>
            ) : null}
            {live.public && connected ? (
              <div class="note-box" style="margin:0">
                <span>Forex, US and world markets always come from the free delayed feed ({live.public.name}, unofficial) — your broker does not supply them.</span>
              </div>
            ) : null}

            {live.needsCode ? (
              <div class="field">
                <label>Shared-feed access code</label>
                <div style="display:flex;gap:8px">
                  <input class="input" style="flex:1" type="password" autocomplete="off" value={code} onInput={(e) => setCode((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && code && void unlockOwner()} />
                  <button class="btn primary" disabled={busy || !code} onClick={() => void unlockOwner()}>
                    Unlock
                  </button>
                </div>
                {codeErr ? <span class="down" style="font-size:calc(13px * var(--ts, 1))">{codeErr}</span> : null}
                <span class="muted" style="font-size:calc(12px * var(--ts, 1))">The owner of this server shares their own broker feed with people who have this code.</span>
              </div>
            ) : null}

            {live.loginUrl ? (
              <a class="btn primary" style="text-decoration:none;align-self:flex-start" href={live.loginUrl}>
                Log in with Angel One
              </a>
            ) : null}

            {accounts.length > 0 ? (
              <div class="conn-card conn-list" data-testid="connected-accounts">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <ShieldCheck size={16} class="up" />
                  <b>Connected accounts ({accounts.length})</b>
                  <span style="flex:1" />
                  {accounts.length > 1 ? (
                    <button class="btn sm" disabled={busy} onClick={() => void disconnect()}>
                      Disconnect all
                    </button>
                  ) : null}
                </div>
                {accounts.map((acc) => {
                  const isPrimary = !!acc.active || (accounts.length === 1 && !acc.id);
                  return (
                    <div key={acc.id ?? acc.label} class="conn-row" data-testid={`conn-acct-${acc.id ?? acc.broker}`}>
                      <div style="min-width:0;flex:1">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                          <b>{acc.label}</b>
                          {isPrimary ? <span class="lp-exp">Chart feed</span> : null}
                          {acc.loginMode === 'daily' ? <span class="lp-prod">Today only · TOTP</span> : acc.loginMode === 'auto' ? <span class="lp-exp">Auto daily</span> : null}
                          {acc.tradeSupported === false ? <span class="lp-prod">Data only</span> : null}
                        </div>
                        {acc.expiresAt ? <div class="muted" style="font-size:calc(11.5px * var(--ts, 1))">Ends ~{istTime(acc.expiresAt)}</div> : null}
                      </div>
                      <div style="display:flex;align-items:center;gap:5px;flex:none">
                        {!isPrimary && acc.id ? (
                          <button class="btn sm" disabled={busy} onClick={() => void makePrimary(acc.id!, acc.label)}>
                            Use for charts
                          </button>
                        ) : null}
                        <button class="btn sm" disabled={busy} onClick={() => void disconnect(acc.id, acc.label)}>
                          Disconnect
                        </button>
                      </div>
                    </div>
                  );
                })}
                {connected?.feedNote ? <span class="muted" style="font-size:calc(12px * var(--ts, 1))">{connected.feedNote}</span> : null}
              </div>
            ) : null}
            {connected ? sip : null}

            {personalOn && savedList.length > 0 ? (
              <div class="conn-card conn-list" data-testid="saved-accounts">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <b>Saved accounts on this device ({savedList.length})</b>
                  <span class="muted" style="font-size:calc(11.5px * var(--ts, 1))">Just enter today’s 6-digit TOTP to reconnect</span>
                </div>
                {savedList.map((p) => {
                  const isLive = accounts.some((a) => a.label.toLowerCase() === p.label.toLowerCase());
                  const lockedRow = savedStore.isEncrypted(p.id) && !savedStore.isReadable(p.id);
                  const needsTotp = p.loginMode === 'daily';
                  return (
                    <div key={p.id} class="saved-row" data-testid={`saved-acct-${p.id}`}>
                      <div class="saved-top">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1">
                          <b>{p.label}</b>
                          {isLive ? <span class="lp-exp">Live</span> : needsTotp ? <span class="lp-prod">Needs TOTP</span> : <span class="lp-exp">Auto daily</span>}
                          {p.encrypted ? <Lock size={11} class="muted" /> : null}
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;flex:none">
                          <button type="button" class="btn sm" disabled={busy} onClick={() => void loadSavedIntoForm(p)}>
                            Edit
                          </button>
                          <button type="button" class="ibtn" aria-label={`Remove ${p.label}`} title={`Remove ${p.label}`} disabled={busy} onClick={() => forgetSavedProfile(p)}>
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      {!isLive ? (
                        <div class="saved-actions">
                          {lockedRow ? (
                            <input
                              class="input saved-in"
                              type="password"
                              autocomplete="off"
                              placeholder="Passphrase"
                              value={rowPass[p.id] ?? ''}
                              onInput={(e) => setRowPass((cur) => ({ ...cur, [p.id]: (e.currentTarget as HTMLInputElement).value }))}
                              onKeyDown={(e) => e.key === 'Enter' && void quickLoginSaved(p)}
                            />
                          ) : null}
                          {needsTotp ? (
                            <input
                              class="input saved-totp num"
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              autocomplete="off"
                              placeholder="6-digit TOTP"
                              aria-label={`6-digit TOTP for ${p.label}`}
                              data-testid={`saved-totp-${p.id}`}
                              value={rowTotp[p.id] ?? ''}
                              onInput={(e) => setRowTotp((cur) => ({ ...cur, [p.id]: (e.currentTarget as HTMLInputElement).value }))}
                              onKeyDown={(e) => e.key === 'Enter' && void quickLoginSaved(p)}
                            />
                          ) : null}
                          <button type="button" class="btn primary sm" disabled={busy} data-testid={`saved-login-${p.id}`} onClick={() => void quickLoginSaved(p)}>
                            Login
                          </button>
                        </div>
                      ) : null}
                      {rowErr[p.id] ? <span class="down" style="font-size:calc(12px * var(--ts, 1))">{rowErr[p.id]}</span> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {personalOn ? (
              !catalog && !catalogErr ? (
                <div class="spinner" />
              ) : catalogErr ? (
                <div class="note-box" style="margin:0"><TriangleAlert size={14} />{catalogErr}</div>
              ) : catalog && catalog.length === 0 ? (
                <p class="muted" style="margin:0">Connecting your own broker is switched off on this server.</p>
              ) : (
                <>
                  <div class="field">
                    <label>{accounts.length > 0 ? 'Add another broker account (same or different broker)' : 'Connect your own broker'}</label>
                    <div class="seg wrap" role="tablist">
                      {catalog!.map((b) => (
                        <button key={b.id} role="tab" aria-selected={sel === b.id} class={sel === b.id ? 'on' : ''} onClick={() => setSel(b.id)}>
                          {b.name}
                          {vault.has(b.id) ? <span class="dot-saved" title="details saved on this device" /> : null}
                        </button>
                      ))}
                    </div>
                  </div>

                  {info ? (
                    <div class="broker-panel">
                      <div>
                        <b>{info.name}</b> <span class="muted">— {info.tagline}</span>
                      </div>
                      <dl class="facts">
                        <dt>Cost</dt>
                        <dd>{info.cost}</dd>
                        <dt>Prices</dt>
                        <dd>{info.feed === 'stream' ? 'Live tick stream' : 'Near-live — asked for every second or so, not tick-by-tick'}</dd>
                        <dt>Login lasts</dt>
                        <dd>{info.loginLife}</dd>
                      </dl>
                      <details>
                        <summary>Where do I find these values?</summary>
                        <ol class="steps">
                          {info.steps.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ol>
                        <a href={info.docsUrl} target="_blank" rel="noopener noreferrer" class="muted" style="font-size:calc(13px * var(--ts, 1))">
                          {info.name} documentation ↗
                        </a>
                      </details>

                      {phase ? (
                        <div class="note-box" style="margin:0">
                          <TriangleAlert size={14} />
                          {phase.text}
                        </div>
                      ) : null}

                      {locked ? (
                        <div class="field unlock-box">
                          <label>
                            <Lock size={12} /> Saved details are locked with your passphrase
                          </label>
                          <div style="display:flex;gap:8px">
                            <input class="input" style="flex:1" type="password" autocomplete="off" placeholder="Your passphrase" value={unlockPass} onInput={(e) => setUnlockPass((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && void unlockSaved()} />
                            <button class="btn primary" disabled={busy || !unlockPass} onClick={() => void unlockSaved()}>
                              Unlock &amp; connect
                            </button>
                          </div>
                          {unlockErr ? <span class="down" style="font-size:calc(13px * var(--ts, 1))">{unlockErr}</span> : null}
                          <span class="muted" style="font-size:calc(12px * var(--ts, 1))">Forgot it? Use “Forget saved details” below and enter them again — the passphrase can't be recovered.</span>
                        </div>
                      ) : (
                        <>
                          {info.anyOf && info.anyOf.length > 0 ? (
                            <span class="muted" style="font-size:calc(13px * var(--ts, 1))">
                              Fill in at least one of: {info.anyOf.map((k) => info.fields.find((f) => f.key === k)?.label ?? k).join(' or ')}.
                            </span>
                          ) : null}
                          {problemOf('anyOf') ? <span class="down" style="font-size:calc(13px * var(--ts, 1))">{problemOf('anyOf')}</span> : null}
                          <label class="check">
                            <input type="checkbox" checked={show} onChange={() => setShow(!show)} />
                            {show ? <Eye size={13} /> : <EyeOff size={13} />} Show what I type
                          </label>
                          <div class="field">
                            <label>
                              Account nickname (optional)
                              <span class="ftag local">for multiple accounts</span>
                            </label>
                            <input
                              class="input"
                              type="text"
                              maxLength={32}
                              autocomplete="off"
                              placeholder="e.g. Main, HUF, Account 2"
                              value={alias}
                              data-testid="connect-alias"
                              onInput={(e) => setAlias((e.currentTarget as HTMLInputElement).value)}
                            />
                            <span class="muted" style="font-size:calc(12px * var(--ts, 1))">Helps tell apart 2–4 accounts of the same broker in the order dropdown.</span>
                          </div>
                          {info.fields.map((f) => (
                            <FieldRow
                              key={f.key}
                              f={f}
                              value={values[f.key] ?? ''}
                              onChange={(v) => setValues((cur) => ({ ...cur, [f.key]: v }))}
                              show={show}
                              problem={problemOf(f.key)}
                              totpMode={f.kind === 'totp' ? totpMode : undefined}
                              onTotpMode={
                                f.kind === 'totp'
                                  ? (m) => {
                                      setTotpMode(m);
                                      setValues((cur) => {
                                        const v = (cur[f.key] ?? '').trim();
                                        if (!v) return cur;
                                        if (m === 'daily' && !isTotpCode(v)) return { ...cur, [f.key]: '' };
                                        if (m === 'auto' && isTotpCode(v)) return { ...cur, [f.key]: '' };
                                        return cur;
                                      });
                                    }
                                  : undefined
                              }
                            />
                          ))}

                          <div class="remember">
                            <label class="check">
                              <input type="checkbox" checked={remember} disabled={!vault.persistent} onChange={() => setRemember(!remember)} />
                              Remember on this device (so I don't have to fill this again)
                            </label>
                            {!vault.persistent ? (
                              <span class="down" style="font-size:calc(13px * var(--ts, 1))">This browser is not keeping data for this site (private window or storage blocked), so nothing can be remembered.</span>
                            ) : (
                              <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
                                Saves all account details locally in this browser (except any 6-digit TOTP code) — tomorrow you only enter the new 6-digit TOTP. Anyone using this browser profile could read it
                                {vault.canEncrypt ? ', so lock with a passphrase below if shared' : ''}.
                              </span>
                            )}
                            {remember && vault.persistent && vault.canEncrypt ? (
                              <>
                                <label class="check">
                                  <input type="checkbox" checked={lock} onChange={() => setLock(!lock)} />
                                  Lock saved details with a passphrase
                                </label>
                                {lock ? (
                                  <div class="field">
                                    <input class="input" type="password" autocomplete="new-password" placeholder={`Passphrase (at least ${MIN_PASSPHRASE} characters)`} value={pass} onInput={(e) => setPass((e.currentTarget as HTMLInputElement).value)} />
                                    <span class="muted" style="font-size:calc(12px * var(--ts, 1))">Asked once each time you open the app, then sign-in is automatic. It is never stored anywhere, so it can't be recovered if you forget it.</span>
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                          </div>

                          {err ? (
                            <div class="note-box" style="margin:0">
                              <TriangleAlert size={14} />
                              <span>{err}</span>
                            </div>
                          ) : null}

                          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                            <button class="btn primary" disabled={busy} onClick={() => void connect()} data-testid="connect-submit">
                              {busy ? 'Connecting…' : accounts.length > 0 ? `Add ${info.name} account` : `Connect ${info.name}`}
                            </button>
                            {Object.keys(values).length > 0 ? (
                              <button
                                type="button"
                                class="btn"
                                disabled={busy}
                                data-testid="connect-clear-form"
                                onClick={() => {
                                  setValues({});
                                  setAlias('');
                                  setSubmitted(false);
                                  setErr('');
                                  setTotpMode('daily');
                                }}
                              >
                                New blank account
                              </button>
                            ) : null}
                            {savedHere ? (
                              <button class="btn danger" disabled={busy} onClick={forget}>
                                <Trash2 size={13} /> Forget saved details
                              </button>
                            ) : null}
                          </div>
                        </>
                      )}
                      {locked ? (
                        <button class="btn danger" style="align-self:flex-start" disabled={busy} onClick={forget}>
                          <Trash2 size={13} /> Forget saved details
                        </button>
                      ) : null}

                      {info.caveats.length > 0 ? (
                        <div class="note-box" style="margin:0;flex-direction:column;gap:4px">
                          {info.caveats.map((c, i) => (
                            <span key={i}>• {c}</span>
                          ))}
                          <span>• Written from {info.name}'s published documentation{info.verified === 'none' ? ' — not even checked against it' : ''}; not yet tried against a live account. If prices look wrong or don't arrive, tell the owner.</span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <p class="muted" style="margin:0;font-size:calc(13px * var(--ts, 1))">
                    <b>Who sees what:</b> when you press Connect, the values marked “sent to the server” travel over HTTPS to this HD Chart server, which uses them to sign in to your broker and keeps them in its memory only while you're connected — never on disk, never in logs. Only connect through a server you run yourself or fully trust. Authenticator secrets are turned into a 6-digit code here in your browser; the secret itself is never sent.
                  </p>
                  {!connected ? sip : null}
                </>
              )
            ) : !live.needsCode && !live.loginUrl ? (
              <p class="muted" style="margin:0">Live data on this server comes from the owner's broker login. Keys and passwords never belong in this web page — they live in the server's environment variables.</p>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
