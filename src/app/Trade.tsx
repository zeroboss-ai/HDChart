// The Trade tab. Two modes that look alike but are not:
//   PAPER (default, always how a visit starts) — practice orders with pretend money, kept in this browser only.
//   LIVE — real orders to the visitor's own broker account, through their own static-IP proxy. It needs four things before the
//          Send button works: a broker login, the server operator's switch, a proxy whose IP was checked, and a deliberate "arm" that
//          expires by itself. Every live order is reviewed on screen before it is sent.
// The broker order code behind Live has never been run against a real account by its author, and the tab says so.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CircleCheck, Circle, Eye, EyeOff, KeyRound, RefreshCw, ShieldAlert, ShieldCheck, TriangleAlert, X } from 'lucide-preact';
import type { BrokerOrder, EgressResult, OrderRequest, TradeCheckResult, TradeProduct, TradeSide, TradeStatus } from '../../shared/protocol';
import { SHORT_MARGIN_PCT, type PaperOrder, type PaperOrderType } from '../data/paper';
import { liveBlocker, maskProxy } from '../data/tradeApi';
import type { SymbolInfo } from '../types';
import { workspace } from '../state/workspace';
import { data, dialog, toast, useSymbol } from './store';
import {
  canTrade, clearLiveState, errText, lastPrices, liveListError, liveOrders, livePositions, optionFacts, orderDraft, paperBook, paperTick, proxyStore, qtyLabel, refreshLiveLists,
  refreshTradeStatus, restoreSavedProxy, setLastPrice, tradeApi, tradeMode, tradeStatus, tradeStatusNote,
} from './trade';

const inr = (n: number, d = 2): string => n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const tick = (s: string): string => s.split(':')[1] ?? s;
const signClass = (n: number): string => (n > 0 ? 'up' : n < 0 ? 'down' : '');

function useNow(ms: number, on: boolean): number {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, on]);
  return t;
}

/**
 * the chart's own quote stream for this symbol, mirrored into `lastPrices` so paper fills and P&L can use it. The free delayed feed
 * only ticks every ~30 s, so one quote is also asked for right away: the ticket never has to sit on "…" waiting for the first tick.
 */
function useLastPrice(sym: SymbolInfo | null | undefined): number | undefined {
  useEffect(() => {
    if (!sym) return;
    let off: (() => void) | undefined;
    let gone = false;
    try {
      const provider = data.registry.providerForSymbol(sym);
      off = provider.subscribeQuote(sym, (q) => setLastPrice(sym.id, q.last));
      if (lastPrices.peek()[sym.id] === undefined && provider.referencePrice) {
        void provider.referencePrice(sym).then((px) => {
          if (!gone && px !== null && lastPrices.peek()[sym.id] === undefined) setLastPrice(sym.id, px);
        }).catch(() => {});
      }
    } catch {
      /* no feed for this symbol right now */
    }
    return () => {
      gone = true;
      off?.();
    };
  }, [sym?.id]);
  return sym ? lastPrices.value[sym.id] : undefined;
}

// ------------------------------------------------------------------------------------------------ the panel

export function TradePanel() {
  const mode = tradeMode.value;
  const ws = workspace.value;
  const symId = (ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0])?.symbolId;
  const sym = useSymbol(symId);
  const st = tradeStatus.value;

  // keep the live status fresh while this tab is open (cheap: one small request every 20 s; the arm countdown comes from it too)
  useEffect(() => {
    void refreshTradeStatus().then(() => restoreSavedProxy());
    const id = setInterval(() => void refreshTradeStatus(), 20_000);
    return () => clearInterval(id);
  }, []);
  // live orders & positions: only while looking at Live with a usable network
  useEffect(() => {
    if (mode !== 'live' || !st?.enabled || !st.supported) return;
    void refreshLiveLists();
    const id = setInterval(() => void refreshLiveLists(), 10_000);
    return () => clearInterval(id);
  }, [mode, st?.enabled, st?.supported, st?.networkReady]);

  return (
    <div class="trade" data-testid="trade-panel">
      <div class="trade-modes" role="group" aria-label="Trading mode">
        <button class={mode === 'paper' ? 'on' : ''} data-testid="trade-mode-paper" aria-pressed={mode === 'paper'} onClick={() => (tradeMode.value = 'paper')}>
          Paper
        </button>
        <button class={`${mode === 'live' ? 'on ' : ''}live`} data-testid="trade-mode-live" aria-pressed={mode === 'live'} onClick={() => (tradeMode.value = 'live')}>
          Live
        </button>
      </div>
      {mode === 'paper' ? <PaperNote /> : <LiveSetup />}
      <Ticket sym={sym} mode={mode} />
      {mode === 'paper' ? <PaperBlotter /> : <LiveBlotter />}
    </div>
  );
}

/**
 * The order sheet inside the option chain: the same ticket as the Trade tab (and the same Paper / Live switch), for the contract picked in the chain.
 * Paper is where a visit starts. Live needs the setup in the Trade tab (broker login, the server's switch, a checked proxy, arming); the ticket says
 * which step is missing.
 */
export function OrderSheet({ sym, side, onOpenTrade }: { sym: SymbolInfo | null | undefined; side: TradeSide; onOpenTrade: () => void }) {
  const mode = tradeMode.value;
  useEffect(() => {
    void refreshTradeStatus().then(() => restoreSavedProxy());
    const id = setInterval(() => void refreshTradeStatus(), 20_000);
    return () => clearInterval(id);
  }, []);
  return (
    <div class="oc-ordersheet" data-testid="chain-ordersheet">
      <div class="trade-modes" role="group" aria-label="Trading mode">
        <button class={mode === 'paper' ? 'on' : ''} data-testid="sheet-mode-paper" aria-pressed={mode === 'paper'} onClick={() => (tradeMode.value = 'paper')}>
          Paper
        </button>
        <button class={`${mode === 'live' ? 'on ' : ''}live`} data-testid="sheet-mode-live" aria-pressed={mode === 'live'} onClick={() => (tradeMode.value = 'live')}>
          Live
        </button>
      </div>
      {mode === 'paper' ? (
        <PaperNote />
      ) : (
        <div class="trade-warn" data-testid="sheet-live-note">
          <TriangleAlert size={15} />
          <span>
            <b>Live</b> sends a real order to your own broker account. Option orders are the newest, least-tested part: the code has never been run against a real account by its author, so start with one lot and check your broker’s order list.
          </span>
        </div>
      )}
      <Ticket key={`${sym?.id ?? ''}:${side}`} sym={sym} mode={mode} side0={side} />
      <div class="trade-row end">
        <button class="btn" data-testid="sheet-open-trade" onClick={onOpenTrade}>
          {mode === 'paper' ? 'Positions & orders in the Trade tab' : 'Live setup & orders in the Trade tab'}
        </button>
      </div>
    </div>
  );
}

function PaperNote() {
  return (
    <div class="trade-note">
      <ShieldCheck size={15} />
      <span>
        <b>Paper trading.</b> Practice with pretend ₹10,00,000. Nothing is sent to any broker. Fills use the prices this chart shows (free prices are about 15 minutes late), so it is a rehearsal, not a promise of real fills.
      </span>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ live setup

function LiveSetup() {
  const st = tradeStatus.value;
  const note = tradeStatusNote.value;
  const now = useNow(1000, !!st?.armed);

  if (!st) {
    return (
      <div class="trade-card" data-testid="live-not-connected">
        <div class="trade-warn">
          <TriangleAlert size={15} />
          <span>Live trading sends orders to <b>your own broker account</b>. Connect it first.</span>
        </div>
        <button class="btn primary" onClick={() => (dialog.value = 'connect')}>
          Connect broker
        </button>
        {note === 'error' ? <div class="muted small">Could not read the trading status from the server. Try again in a moment.</div> : null}
      </div>
    );
  }
  if (!st.enabled || !st.supported) {
    return (
      <div class="trade-card" data-testid="live-off">
        <div class="trade-warn">
          <ShieldAlert size={15} />
          <span>{!st.enabled ? 'The person running this server has not switched on real orders. Paper trading still works.' : 'Real orders are not available for your broker yet. Paper trading still works.'}</span>
        </div>
      </div>
    );
  }
  return (
    <div class="trade-card" data-testid="live-setup">
      <div class="trade-warn danger">
        <TriangleAlert size={15} />
        <span>
          <b>Real money.</b> Orders go to your {brokerName(st.broker)} account. The order code for this broker was written from its documentation and <b>has not been tested on a live account</b> by its author. First test: 1 share, a limit price a few percent away from the market, then cancel it.
          {st.note ? <> {st.note}</> : null}
        </span>
      </div>
      <Step n={1} done label="Broker connected" detail={brokerName(st.broker)} />
      <ProxyStep st={st} />
      <ArmStep st={st} now={now} />
    </div>
  );
}

const brokerName = (id: string): string => ({ angel: 'Angel One', upstox: 'Upstox', kotak: 'Kotak Neo', groww: 'Groww' } as Record<string, string>)[id] ?? id;

function Step(props: { n: number; done: boolean; label: string; detail?: string; children?: preact.ComponentChildren }) {
  return (
    <div class={`trade-step${props.done ? ' done' : ''}`}>
      <div class="trade-step-h">
        {props.done ? <CircleCheck size={15} /> : <Circle size={15} />}
        <b>
          {props.n}. {props.label}
        </b>
        {props.detail ? <span class="muted">{props.detail}</span> : null}
      </div>
      {props.children}
    </div>
  );
}

function ProxyStep({ st }: { st: TradeStatus }) {
  const [text, setText] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<'' | 'save' | 'check' | 'clear'>('');
  const [err, setErr] = useState('');
  const [egress, setEgress] = useState<EgressResult | null>(null);
  const savedLocally = useMemo(() => proxyStore.load() !== null, [st.proxy?.host]);

  const run = async (what: 'save' | 'check' | 'clear', f: () => Promise<void>): Promise<void> => {
    setBusy(what);
    setErr('');
    try {
      await f();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy('');
      void refreshTradeStatus();
    }
  };
  const checkIp = async (): Promise<void> => {
    const r = await tradeApi.checkIp();
    setEgress(r);
  };

  const ready = st.networkReady;
  return (
    <Step n={2} done={ready} label="Static IP (proxy)" detail={st.proxy ? st.proxy.host : st.allowDirect ? 'optional on this server' : undefined}>
      {ready && st.proxy?.ip ? (
        <div class="trade-ip" data-testid="trade-ip">
          Your orders leave from <b>{st.proxy.ip}</b>. Register exactly this IP in your broker's API settings.
        </div>
      ) : null}
      {ready && !st.proxy ? <div class="trade-ip">This server sends orders from its own IP. Register that IP with your broker.</div> : null}
      {!ready && st.networkMessage ? <div class="muted small">{st.networkMessage}</div> : null}
      <div class="muted small">
        Brokers accept orders only from the static IP you registered. Buy one from a provider such as staticip.in and paste its HTTP/HTTPS proxy address here. Only your orders use it.
      </div>
      {!st.proxy ? (
        <>
          <div class="trade-row">
            <input
              class="input"
              data-testid="trade-proxy-input"
              type={(show ? 'text' : 'password') as 'text'}
              autocomplete="off"
              spellcheck={false}
              placeholder="http://user:password@host:port"
              aria-label="Static IP proxy address"
              value={text}
              onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
            />
            <button class="ibtn" aria-label={show ? 'Hide the proxy address' : 'Show the proxy address'} onClick={() => setShow(!show)}>
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <label class="check small">
            <input type="checkbox" checked={remember} onChange={() => setRemember(!remember)} />
            Remember on this device
          </label>
          <div class="trade-row">
            <button
              class="btn primary"
              data-testid="trade-proxy-save"
              disabled={!text.trim() || busy !== ''}
              onClick={() =>
                void run('save', async () => {
                  const t = text.trim();
                  await tradeApi.setProxy(t);
                  if (remember) proxyStore.save(t);
                  else proxyStore.forget();
                  setText('');
                  setShow(false);
                  setEgress(null);
                  await checkIp(); // go straight to the IP check: that is what the visitor wants to know
                })
              }
            >
              <KeyRound size={14} /> {busy === 'save' ? 'Checking…' : 'Save & check IP'}
            </button>
            {savedLocally ? (
              <button class="btn" disabled={busy !== ''} onClick={() => void run('save', async () => { const s = proxyStore.load(); if (s) { await tradeApi.setProxy(s); setEgress(null); await checkIp(); } })}>
                Use saved
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <div class="trade-row">
          <button class="btn" data-testid="trade-proxy-check" disabled={busy !== ''} onClick={() => void run('check', checkIp)}>
            <RefreshCw size={14} /> {busy === 'check' ? 'Checking…' : 'Check IP'}
          </button>
          <button
            class="btn danger"
            data-testid="trade-proxy-clear"
            disabled={busy !== ''}
            onClick={() =>
              void run('clear', async () => {
                await tradeApi.clearProxy();
                proxyStore.forget();
                setEgress(null);
              })
            }
          >
            <X size={14} /> Remove
          </button>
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
      {st.proxy && !st.proxy.ip && !egress ? <div class="muted small">Press “Check IP” to confirm the proxy gives you a different IP before orders are allowed.</div> : null}
    </Step>
  );
}

function ArmStep({ st, now }: { st: TradeStatus; now: number }) {
  const [asking, setAsking] = useState(false);
  const [ack, setAck] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const left = st.armed && st.armedUntil ? Math.max(0, st.armedUntil - now) : 0;
  const mm = Math.floor(left / 60000);
  const ss = Math.floor((left % 60000) / 1000);

  const set = async (armed: boolean): Promise<void> => {
    setBusy(true);
    setErr('');
    try {
      await tradeApi.arm(armed, armed && ack);
      setAsking(false);
      setAck(false);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
      void refreshTradeStatus();
    }
  };

  return (
    <Step n={3} done={st.armed} label="Arm live trading" detail={st.armed ? `${mm}:${String(ss).padStart(2, '0')} left` : undefined}>
      {st.armed ? (
        <div class="trade-row">
          <span class="muted small">Armed. It switches off by itself when the time runs out.</span>
          <button class="btn" data-testid="trade-disarm" disabled={busy} onClick={() => void set(false)}>
            Disarm
          </button>
        </div>
      ) : asking ? (
        <div class="trade-confirm">
          <label class="check small">
            <input type="checkbox" data-testid="trade-ack" checked={ack} onChange={() => setAck(!ack)} />
            <span>I understand this lets HD Chart send <b>real orders</b> to my broker account, and that the order code is untested on a live account.</span>
          </label>
          <div class="trade-row">
            <button class="btn danger" data-testid="trade-arm-confirm" disabled={!ack || busy || !st.networkReady} onClick={() => void set(true)}>
              Arm live trading
            </button>
            <button class="btn" onClick={() => (setAsking(false), setAck(false))}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button class="btn" data-testid="trade-arm" disabled={!st.networkReady} onClick={() => setAsking(true)}>
          Arm live trading…
        </button>
      )}
      {!st.networkReady && !st.armed ? <div class="muted small">Finish step 2 first.</div> : null}
      {err ? (
        <div class="trade-result bad" role="alert">
          {err}
        </div>
      ) : null}
    </Step>
  );
}

// ------------------------------------------------------------------------------------------------ order ticket

type Review = { req: OrderRequest } | null;

/** The order ticket. `side0` starts it on Buy or Sell (the option chain's order sheet uses it). Shares are ordered in shares; an option in LOTS
 *  (the order itself carries units = lots × lot size, which is what the broker and the paper book count). */
export function Ticket({ sym, mode, side0 }: { sym: SymbolInfo | null | undefined; mode: 'paper' | 'live'; side0?: TradeSide }) {
  const [side, setSide] = useState<TradeSide>(side0 ?? 'BUY');
  const [product, setProduct] = useState<TradeProduct>('DELIVERY');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [otype, setOtype] = useState<PaperOrderType>('LIMIT');
  const [trigger, setTrigger] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<TradeCheckResult | null>(null);
  const [review, setReview] = useState<Review>(null);
  const [sending, setSending] = useState(false);
  const last = useLastPrice(sym);
  const st = tradeStatus.value;
  const note = tradeStatusNote.value;
  const msgRef = useRef<HTMLDivElement>(null);

  // a new symbol (or switching mode) starts a clean ticket: a stale price from the previous symbol must never be sent
  const prefilled = useRef(false);
  const triggerTouched = useRef(false);
  useEffect(() => {
    prefilled.current = false;
    triggerTouched.current = false;
    setPrice('');
    setTrigger('');
    setCheck(null);
    setReview(null);
    setMsg(null);
  }, [sym?.id, mode]);
  // pre-fill the limit price with the last price ONCE per symbol, when it is first known — never again, so deleting the digits to type
  // a different price does not snap back to the market price under the visitor's fingers
  useEffect(() => {
    if (prefilled.current || last === undefined || !sym) return;
    prefilled.current = true;
    setPrice(last.toFixed(Math.max(0, Math.min(4, sym.precision ?? 2))));
  }, [last, sym?.id]);
  useEffect(() => {
    setCheck(null);
    setReview(null);
  }, [side, product, qty, price, trigger, otype]);
  // live orders are limit-only: switching to Live drops a market or stop choice
  useEffect(() => {
    if (mode === 'live' && otype !== 'LIMIT') setOtype('LIMIT');
  }, [mode]);
  // a stop starts with a sensible trigger (1 % beyond the last price, on the side a stop must be) — until the visitor types their own
  const keepTrigger = useRef(false);
  useEffect(() => {
    if (keepTrigger.current) {
      keepTrigger.current = false; // this change came from the chart's menu, which chose the trigger itself
      return;
    }
    triggerTouched.current = false;
    setTrigger('');
  }, [otype, side]);
  // a ticket filled in from the chart's right-click menu ("Buy limit at ₹…"): take it once, for the chart's own symbol
  const draft = orderDraft.value;
  useEffect(() => {
    if (!draft || !sym || draft.symId !== sym.id) return;
    orderDraft.value = null;
    if (!canTrade(sym, mode)) return;
    if (draft.price === undefined || draft.type === undefined) {
      // the chart's Buy / Sell buttons: just the side — the price stays the last price, the type whatever is chosen
      setSide(draft.side);
      setMsg(null);
      setCheck(null);
      setReview(null);
      return;
    }
    const dp = Math.max(0, Math.min(4, sym.precision ?? 2));
    const px = draft.price.toFixed(dp);
    const type: PaperOrderType = mode === 'live' ? 'LIMIT' : draft.type; // live orders are limit-only
    prefilled.current = true; // the last price must not overwrite it
    if (draft.side !== side || type !== otype) keepTrigger.current = true; // (the reset effect above only runs when one of them changes)
    triggerTouched.current = true;
    setSide(draft.side);
    setOtype(type);
    if (type === 'SL-M') {
      setTrigger(px);
    } else setPrice(px);
    if (type !== 'SL-M') setTrigger('');
    setMsg(null);
    setCheck(null);
    setReview(null);
  }, [draft, sym?.id, mode]);
  useEffect(() => {
    if ((otype !== 'SL' && otype !== 'SL-M') || triggerTouched.current || last === undefined || !sym || trigger !== '') return;
    const dp = Math.max(0, Math.min(4, sym.precision ?? 2));
    const t = (Math.round((last * (side === 'BUY' ? 1.01 : 0.99)) / step) * step).toFixed(dp);
    setTrigger(t);
    if (otype === 'SL') setPrice(t); // the limit starts at the trigger: the tightest legal limit
  }, [otype, side, last, trigger, sym?.id]);

  const isOption = sym?.kind === 'option';
  const opt = optionFacts(sym);
  const lots = Number(qty);
  const q = isOption ? (opt ? lots * opt.lot : NaN) : lots; // units: what is sent
  const p = Number(price);
  const trig = Number(trigger);
  const stop = otype === 'SL' || otype === 'SL-M';
  const needsLimit = otype === 'LIMIT' || otype === 'SL';
  const validCommon = !!sym && Number.isInteger(lots) && lots >= 1 && Number.isInteger(q) && q >= 1;
  const valid = validCommon && (!needsLimit || (Number.isFinite(p) && p > 0)) && (!stop || (trigger !== '' && Number.isFinite(trig) && trig > 0)) && (otype !== 'MARKET' || last !== undefined);
  // a live order is always a plain limit order
  const order: OrderRequest | null = valid && sym && otype === 'LIMIT' ? { sym: sym.id, side, qty: q, price: p, product } : null;
  const paperReq = valid && sym ? { sym: sym.id, side, qty: q, price: needsLimit ? p : 0, product, type: otype, ...(stop ? { trigger: trig } : {}), ...(opt ? { lot: opt.lot, mpx: opt.strike } : {}) } : null;
  const valuePx = otype === 'MARKET' ? last : otype === 'SL-M' ? trig : p;
  const isFuture = sym?.kind === 'future';
  const what = (units: number): string => qtyLabel(units, opt?.lot);
  // selling an option you may not hold: what a paper short blocks (a rough stand-in for SPAN; see data/paper.ts)
  const shortNote = isOption && side === 'SELL' && opt && Number.isFinite(q) ? Math.round(q * opt.strike * SHORT_MARGIN_PCT) : undefined;
  const tickable = canTrade(sym, mode);
  const blocker = mode === 'live' ? liveBlocker(st, note) : null;
  const step = sym && sym.tickSize > 0 ? sym.tickSize : 0.05;

  const placePaper = (): void => {
    if (!paperReq) return;
    const r = paperBook.place(paperReq, last);
    if (!r.ok) setMsg({ kind: 'bad', text: r.message });
    else
      setMsg({
        kind: 'ok',
        text:
          r.order.state === 'filled'
            ? `Paper order filled: ${paperReq.side} ${what(paperReq.qty)} ${tick(paperReq.sym)} @ ₹${inr(r.order.fillPrice ?? r.order.price)}`
            : otype === 'SL-M'
              ? `Paper stop placed (${r.order.id}). It becomes a market order when the price reaches ₹${inr(trig)}.`
              : otype === 'SL'
                ? `Paper stop-limit placed (${r.order.id}). At ₹${inr(trig)} it becomes a limit order at ₹${inr(p)}.`
                : `Paper order placed (${r.order.id}). It fills when the price reaches ₹${inr(p)}.`,
      });
  };

  // the answer to a press of Send / Buy appears under the button: bring it into view (in the option chain's sheet it can be below the fold)
  useEffect(() => {
    if (msg) msgRef.current?.scrollIntoView({ block: 'nearest' });
  }, [msg]);

  const doCheck = async (): Promise<void> => {
    if (!order) return;
    setChecking(true);
    setMsg(null);
    try {
      setCheck(await tradeApi.check(order));
    } catch (e) {
      setCheck(null);
      setMsg({ kind: 'bad', text: errText(e) });
    } finally {
      setChecking(false);
    }
  };

  const send = async (): Promise<void> => {
    if (!review) return;
    setSending(true);
    try {
      const r = await tradeApi.place(review.req);
      setMsg({ kind: 'ok', text: `Order sent to ${brokerName(r.broker)}. Order number ${r.orderId}. Check the list below for its status.` });
      toast('Live order sent', `${review.req.side} ${what(review.req.qty)} ${tick(review.req.sym)} @ ₹${inr(review.req.price)} · #${r.orderId}`, 'info', 8000);
      setReview(null);
      void refreshLiveLists();
    } catch (e) {
      setMsg({ kind: 'bad', text: errText(e) });
      setReview(null);
    } finally {
      setSending(false);
      void refreshTradeStatus();
    }
  };

  return (
    <div class="trade-card" data-testid="trade-ticket">
      <div class="trade-sym">
        {sym ? (
          <>
            <b data-testid="trade-sym">{sym.ticker}</b>
            <span class="muted small">{isOption && opt ? `lot ${opt.lot}` : sym.exchange}</span>
            <span class="trade-last" data-testid="trade-last">
              {last !== undefined ? `₹${inr(last, sym.precision ?? 2)}` : '…'}
            </span>
          </>
        ) : (
          <span class="muted">Loading symbol…</span>
        )}
      </div>
      {sym && !tickable ? (
        <div class="muted small" data-testid="trade-untradable">
          {isFuture ? 'Orders on futures are not available yet — you can chart and watch them. Options and shares can be traded.' : sym.kind === 'index' ? 'An index cannot be bought itself. Open the option chain and trade one of its calls or puts, or pick a share on the chart.' : mode === 'live' ? 'Live orders cover NSE and BSE shares and NSE options. Pick one on the chart or in the option chain.' : 'This symbol cannot be paper traded.'}
        </div>
      ) : null}
      <div class="trade-grid">
        <div class="field">
          <label>Side</label>
          <div class="seg trade-side" role="group" aria-label="Buy or sell">
            <button class={side === 'BUY' ? 'on buy' : ''} data-testid="trade-side-buy" aria-pressed={side === 'BUY'} onClick={() => setSide('BUY')}>
              Buy
            </button>
            <button class={side === 'SELL' ? 'on sell' : ''} data-testid="trade-side-sell" aria-pressed={side === 'SELL'} onClick={() => setSide('SELL')}>
              Sell
            </button>
          </div>
        </div>
        <div class="field">
          <label>Product</label>
          <div class="seg" role="group" aria-label="Product">
            <button class={product === 'DELIVERY' ? 'on' : ''} data-testid="trade-prod-delivery" aria-pressed={product === 'DELIVERY'} onClick={() => setProduct('DELIVERY')} title={isOption ? 'NRML: the position stays open until you close it or the contract expires' : 'Delivery: you keep the shares'}>
              {isOption ? 'NRML' : 'Delivery'}
            </button>
            <button class={product === 'INTRADAY' ? 'on' : ''} data-testid="trade-prod-intraday" aria-pressed={product === 'INTRADAY'} onClick={() => setProduct('INTRADAY')} title={isOption ? 'MIS: squared off by the broker before the close' : 'Intraday: squared off by the broker before the close'}>
              {isOption ? 'MIS' : 'Intraday'}
            </button>
          </div>
        </div>
        {mode === 'paper' ? (
          <div class="field span2">
            <label>Order type</label>
            <div class="seg" role="group" aria-label="Order type">
              {([['LIMIT', 'Limit', 'limit', 'Waits for your price'], ['MARKET', 'Market', 'market', 'Fills now at the last price'], ['SL', 'SL', 'sl', 'Stop-loss limit: at the trigger it becomes a limit order'], ['SL-M', 'SL-M', 'slm', 'Stop-loss market: at the trigger it becomes a market order']] as const).map(([t, label, id, tip]) => (
                <button key={t} class={otype === t ? 'on' : ''} data-testid={`trade-type-${id}`} aria-pressed={otype === t} title={tip} onClick={() => setOtype(t)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div class="field">
          <label for="trade-qty">{isOption ? 'Lots' : 'Quantity'}</label>
          <input id="trade-qty" class="input" data-testid="trade-qty" type="number" inputMode="numeric" min={1} step={1} value={qty} onInput={(e) => setQty((e.currentTarget as HTMLInputElement).value)} />
          {isOption && opt ? (
            <span class="muted small" data-testid="trade-units">
              {Number.isInteger(lots) && lots >= 1 ? `= ${lots * opt.lot} units (1 lot = ${opt.lot})` : `1 lot = ${opt.lot} units`}
            </span>
          ) : null}
        </div>
        {stop ? (
          <div class="field">
            <label for="trade-trigger">Trigger price ₹</label>
            <input
              id="trade-trigger"
              class="input"
              data-testid="trade-trigger"
              type="number"
              inputMode="decimal"
              min={0}
              step={step}
              value={trigger}
              onInput={(e) => {
                triggerTouched.current = true;
                setTrigger((e.currentTarget as HTMLInputElement).value);
              }}
            />
          </div>
        ) : null}
        {needsLimit ? (
          <div class="field">
            <label for="trade-price">Limit price ₹</label>
            <div class="trade-row">
              <input id="trade-price" class="input" data-testid="trade-price" type="number" inputMode="decimal" min={0} step={step} value={price} onInput={(e) => setPrice((e.currentTarget as HTMLInputElement).value)} />
              <button class="btn" disabled={last === undefined || !sym} title="Use the last price" onClick={() => last !== undefined && sym && setPrice(last.toFixed(Math.max(0, Math.min(4, sym.precision ?? 2))))}>
                Last
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <div class="muted small" data-testid="trade-value">
        {mode === 'live'
          ? order
            ? `${isOption ? 'Premium ' : 'Order value '}about ₹${inr(order.qty * order.price, 0)} · limit order, valid for the day`
            : isOption ? 'Enter a whole number of lots and a limit price.' : 'Enter a whole quantity and a limit price.'
          : !valid
            ? otype === 'MARKET'
              ? `Enter a whole ${isOption ? 'number of lots' : 'quantity'}. A market order needs the last price.`
              : stop
                ? `Enter a whole ${isOption ? 'number of lots' : 'quantity'} and a trigger price` + (needsLimit ? ' and a limit price.' : '.')
                : `Enter a whole ${isOption ? 'number of lots' : 'quantity'} and a limit price.`
            : `${isOption ? 'Premium' : 'Order value'} about ₹${inr(q * (valuePx ?? 0), 0)} · ${otype === 'LIMIT' ? 'limit order' : otype === 'MARKET' ? 'at the last price' : otype === 'SL' ? 'stop-loss limit' : 'stop-loss market, fills at the price that crosses the trigger'}`}
      </div>
      {isOption && mode === 'paper' ? (
        <div class="muted small" data-testid="trade-option-note">
          {shortNote !== undefined ? `Selling an option you do not hold opens a short: about ₹${inr(shortNote, 0)} of paper margin is blocked (${Math.round(SHORT_MARGIN_PCT * 100)}% of strike × units, a rough stand-in for the exchange's SPAN margin). ` : ''}
          Paper options are not settled at expiry: close the position before the contract expires.
        </div>
      ) : null}
      {isOption && mode === 'live' && side === 'SELL' ? (
        <div class="trade-warn" data-testid="trade-short-warn">
          <TriangleAlert size={15} />
          <span>Selling an option you do not already hold opens a <b>short position</b>: your loss can be far larger than the premium you receive. Your broker’s margin rules decide whether it is accepted.</span>
        </div>
      ) : null}
      {mode === 'live' ? (
        <div class="muted small" data-testid="trade-live-types">
          Live orders are limit orders only, valid for the day. Market and stop-loss orders are available in Paper mode.
        </div>
      ) : null}

      {mode === 'paper' ? (
        <button class={`btn trade-go ${side === 'BUY' ? 'buy' : 'sell'}`} data-testid="trade-submit" disabled={!paperReq || !tickable} onClick={placePaper}>
          {side === 'BUY' ? 'Buy' : 'Sell'} (paper)
        </button>
      ) : review ? (
        <div class="trade-review" data-testid="trade-review">
          <b>Check this before it goes to your broker</b>
          <div>
            {review.req.side} {isOption ? what(review.req.qty) : review.req.qty} × {tick(review.req.sym)} at ₹{inr(review.req.price)} limit · {isOption ? (review.req.product === 'DELIVERY' ? 'NRML' : 'MIS') : review.req.product === 'DELIVERY' ? 'Delivery' : 'Intraday'}
          </div>
          <div class="muted small">
            About ₹{inr(review.req.qty * review.req.price, 0)} · from {tradeStatus.value?.proxy?.ip ?? 'this server’s IP'} · real money
          </div>
          <div class="trade-row">
            <button class="btn danger" data-testid="trade-send" disabled={sending} onClick={() => void send()}>
              {sending ? 'Sending…' : 'Send real order'}
            </button>
            <button class="btn" disabled={sending} onClick={() => setReview(null)}>
              Back
            </button>
          </div>
        </div>
      ) : (
        <div class="trade-row wrap">
          <button class="btn" data-testid="trade-check" disabled={!order || !tickable || checking || !st?.enabled || !st?.supported} onClick={() => void doCheck()} title="Runs every safety check and shows the exact request. Sends nothing.">
            {checking ? 'Checking…' : 'Check order (no send)'}
          </button>
          <button class="btn danger" data-testid="trade-review-btn" disabled={!order || !tickable || !!blocker} onClick={() => order && setReview({ req: order })}>
            Review & send…
          </button>
        </div>
      )}
      {mode === 'live' && blocker ? (
        <div class="muted small" data-testid="trade-blocker">
          {blocker}
        </div>
      ) : null}
      {check ? <CheckCard c={check} /> : null}
      {msg ? (
        <div class={`trade-result ${msg.kind}`} role={msg.kind === 'bad' ? 'alert' : 'status'} data-testid="trade-msg" ref={msgRef}>
          {msg.text}
        </div>
      ) : null}
    </div>
  );
}

function CheckCard({ c }: { c: TradeCheckResult }) {
  return (
    <div class="trade-check" data-testid="trade-check-result">
      <b>{c.ok ? 'All checks pass. Nothing was sent.' : 'Not ready. Nothing was sent.'}</b>
      <ul>
        {c.checks.map((x) => (
          <li key={x.name} class={x.ok ? 'ok' : 'bad'}>
            <span aria-hidden="true">{x.ok ? '✓' : '✗'}</span> <b>{x.name}</b>: {x.note}
          </li>
        ))}
      </ul>
      {c.request ? (
        <details>
          <summary>The exact request (secrets hidden)</summary>
          <pre>
            {c.request.method} {c.request.url}
            {'\n'}Headers: {c.request.headers.join(', ')}
            {'\n'}
            {JSON.stringify(c.request.body, null, 2)}
          </pre>
          <div class="muted small">Compare this with your broker's API documentation before the first real order.</div>
        </details>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ lists

function PaperBlotter() {
  void paperTick.value;
  const prices = lastPrices.value;
  const book = paperBook;
  const sum = book.summary(prices);
  const open = book.open();
  const done = book.state.orders.filter((o) => o.state !== 'open').slice(-8).reverse();
  return (
    <div class="trade-card" data-testid="paper-blotter">
      <div class="trade-sum">
        <div>
          <span class="muted small">Cash</span>
          <b data-testid="paper-cash">₹{inr(sum.cash, 0)}</b>
        </div>
        <div>
          <span class="muted small">Equity</span>
          <b data-testid="paper-equity">₹{inr(sum.equity, 0)}</b>
        </div>
        {sum.margin > 0 ? (
          <div title="Cash blocked as margin for short options. It is still yours; it just cannot be spent while the short is open.">
            <span class="muted small">Margin blocked</span>
            <b data-testid="paper-margin">₹{inr(sum.margin, 0)}</b>
          </div>
        ) : null}
        <div>
          <span class="muted small">Profit / loss</span>
          <b class={signClass(sum.total)} data-testid="paper-total">
            {sum.total >= 0 ? '+' : '−'}₹{inr(Math.abs(sum.total), 0)}
          </b>
        </div>
      </div>
      <div class="menu-title">Positions</div>
      {book.state.positions.length === 0 ? <div class="muted small pad">No positions.</div> : null}
      {book.state.positions.map((p) => {
        const last = prices[p.sym];
        const pnl = last !== undefined ? (last - p.avg) * p.qty : undefined;
        return (
          <div key={p.sym} class="trade-line" data-testid="paper-position">
            <b>{tick(p.sym)}</b>
            <span>
              {p.qty > 0 ? '' : 'short '}
              {qtyLabel(Math.abs(p.qty), p.lot)} @ ₹{inr(p.avg)}
            </span>
            <span class={signClass(pnl ?? 0)}>{pnl === undefined ? '…' : `${pnl >= 0 ? '+' : '−'}₹${inr(Math.abs(pnl), 0)}`}</span>
          </div>
        );
      })}
      <div class="menu-title">Open orders</div>
      {open.length === 0 ? <div class="muted small pad">No open orders.</div> : null}
      {open.map((o) => (
        <PaperOrderLine key={o.id} o={o} onCancel={() => book.cancel(o.id)} />
      ))}
      {done.length > 0 ? <div class="menu-title">Recent</div> : null}
      {done.map((o) => (
        <PaperOrderLine key={o.id} o={o} />
      ))}
      <div class="trade-row end">
        <button
          class="btn danger"
          data-testid="paper-reset"
          onClick={() => {
            if (window.confirm('Reset the paper account to ₹10,00,000 and delete its orders and positions?')) book.reset();
          }}
        >
          Reset paper account
        </button>
      </div>
      {!book.persistent ? <div class="muted small pad">This browser will not keep the paper account after you close it.</div> : null}
    </div>
  );
}

function paperOrderWhat(o: PaperOrder): string {
  if (o.state === 'filled') return `@ ₹${inr(o.fillPrice ?? o.price)}`;
  if (o.type === 'SL-M') return `stop ₹${inr(o.trigger ?? o.price)}`;
  if (o.type === 'SL') return `stop ₹${inr(o.trigger ?? o.price)} → limit ₹${inr(o.price)}`;
  if (o.type === 'MARKET') return `at market`;
  return `@ ₹${inr(o.price)}`;
}

function PaperOrderLine({ o, onCancel }: { o: PaperOrder; onCancel?: () => void }) {
  return (
    <div class="trade-line" data-testid="paper-order" data-state={o.state} data-type={o.type ?? 'LIMIT'} title={o.note}>
      <b class={o.side === 'BUY' ? 'up' : 'down'}>{o.side}</b>
      <span>
        {qtyLabel(o.qty, o.lot)} {tick(o.sym)} {paperOrderWhat(o)}
      </span>
      {o.type && o.type !== 'LIMIT' ? <span class="tag">{o.type}</span> : null}
      <span class="muted small">{o.state === 'open' ? (o.triggered ? 'triggered, waiting' : 'waiting') : o.state}</span>
      {onCancel ? (
        <button class="ibtn" aria-label={`Cancel paper order ${o.id}`} onClick={onCancel}>
          <X size={14} />
        </button>
      ) : null}
    </div>
  );
}

function LiveBlotter() {
  const st = tradeStatus.value;
  const orders = liveOrders.value;
  const positions = livePositions.value;
  const err = liveListError.value;
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  if (!st || !st.enabled || !st.supported) return null;

  const cancel = async (o: BrokerOrder): Promise<void> => {
    setBusy(o.id);
    setMsg('');
    try {
      await tradeApi.cancel(o.id);
      setMsg(`Cancel request sent for ${o.id}.`);
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy('');
      void refreshLiveLists();
    }
  };

  return (
    <div class="trade-card" data-testid="live-blotter">
      <div class="trade-row">
        <span class="menu-title" style="padding:0;flex:1">
          Your broker's orders
        </span>
        <button class="btn" data-testid="live-refresh" onClick={() => void refreshLiveLists()}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>
      {err ? (
        <div class="trade-result bad" role="alert">
          {err}
        </div>
      ) : null}
      {orders === null && !err ? <div class="muted small pad">Loading…</div> : null}
      {orders?.length === 0 ? <div class="muted small pad">No orders today.</div> : null}
      {orders?.map((o) => (
        <div key={o.id} class="trade-line" data-testid="live-order" data-state={o.state}>
          <b class={o.side === 'SELL' ? 'down' : 'up'}>{o.side ?? '—'}</b>
          <span>
            {o.qty} {o.ticker} @ ₹{inr(o.price)}
            {o.filled > 0 ? ` · filled ${o.filled}` : ''}
          </span>
          <span class="muted small" title={o.text}>
            {o.state}
          </span>
          {o.state === 'open' || o.state === 'partial' ? (
            <button class="ibtn" aria-label={`Cancel order ${o.id}`} data-testid="live-cancel" disabled={busy === o.id || !st.networkReady} onClick={() => void cancel(o)}>
              <X size={14} />
            </button>
          ) : null}
        </div>
      ))}
      {msg ? (
        <div class="muted small pad" role="status">
          {msg}
        </div>
      ) : null}
      <div class="menu-title">Positions</div>
      {positions?.length === 0 ? <div class="muted small pad">No positions.</div> : null}
      {positions?.map((p, i) => (
        <div key={`${p.ticker}${i}`} class="trade-line" data-testid="live-position">
          <b>{p.ticker}</b>
          <span>
            {p.qty} @ ₹{inr(p.avgPrice)}
          </span>
          <span class={signClass(p.pnl ?? 0)}>{p.pnl === undefined ? '' : `${p.pnl >= 0 ? '+' : '−'}₹${inr(Math.abs(p.pnl), 0)}`}</span>
        </div>
      ))}
      <div class="muted small pad">Lists come straight from your broker. Cancel only works for orders that are still open.</div>
    </div>
  );
}

export { clearLiveState, maskProxy };
