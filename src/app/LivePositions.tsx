// Live broker positions (Kotak Neo, Angel One, Upstox, Groww) + Sidebar Positions panel.
// Shows ALL running broker positions with live LTP, live P&L, Cut/Exit and Add buttons (compact bottom-right popup).
// Closed-today (qty === 0) positions appear cleanly below. Works in both Trader Mode (web & mobile) and Sidebar tab.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Minus, Plus, RefreshCw, Search, X } from 'lucide-preact';
import type { BrokerPosition, HubSymbol } from '../../shared/protocol';
import { formatPrice } from '../chart/format';
import { brokerEpoch, data, toast } from './store';
import {
  connectedAccounts,
  errText,
  getOrderedAccounts,
  getSelectedAccount,
  lastPrices,
  liveListError,
  liveOrders,
  livePositions,
  paperBook,
  paperTick,
  refreshLiveLists,
  refreshTradeStatus,
  setSelectedAccount,
  tradeApi,
  tradeMode,
  tradeStatus,
} from './trade';

const inr = (n: number, d = 2): string => n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '–' : `${n > 0 ? '+' : n < 0 ? '−' : ''}₹${inr(Math.abs(n), 0)}`);
const tone = (n: number | undefined): string => (n === undefined || n === 0 ? '' : n > 0 ? 'up' : 'down');
const roundTick = (n: number, tick = 0.05): number => Number((Math.round(n / tick) * tick).toFixed(2));
const mapProduct = (p?: string): 'DELIVERY' | 'INTRADAY' => (p && /MIS|INTRA|I$/i.test(p) ? 'INTRADAY' : 'DELIVERY');

const MONTH_SHORT = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const MONTH_FULL = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'] as const;
const MONTH_LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const CANON_EXP_RE = /(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(?:FUT|\d+(?:\.\d+)?(?:CE|PE))$/i;

/** Infer ISO expiry ("2026-12-29") from a canonical id/ticker when `p.expiry` is absent. */
export function inferExpiry(explicit: string | undefined, sym: string | undefined, ticker: string): string | undefined {
  if (explicit && /^\d{4}-\d{2}-\d{2}$/.test(explicit)) return explicit;
  for (const s of [sym ?? '', ticker]) {
    const clean = s.includes(':') ? (s.split(':')[1] ?? s) : s;
    const m = CANON_EXP_RE.exec(clean);
    if (!m) continue;
    const idx = MONTH_SHORT.indexOf(m[2].toLowerCase() as (typeof MONTH_SHORT)[number]);
    if (idx >= 0) return `20${m[3]}-${String(idx + 1).padStart(2, '0')}-${m[1]}`;
  }
  return undefined;
}

/** "2026-12-29" → "29 Dec 26" */
export function shortExpiry(iso: string | undefined): string | undefined {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const mi = Number(iso.slice(5, 7)) - 1;
  if (mi < 0 || mi > 11) return undefined;
  return `${Number(iso.slice(8, 10))} ${MONTH_LABEL[mi]} ${iso.slice(2, 4)}`;
}

/** Deterministic comparator so positions never jump or blink between broker polls. */
export const sortBrokerPositions = (list: readonly BrokerPosition[]): BrokerPosition[] =>
  [...list].sort((a, b) => a.ticker.localeCompare(b.ticker) || (a.product ?? '').localeCompare(b.product ?? '') || (a.sym ?? '').localeCompare(b.sym ?? ''));

/** Match whitespace-separated tokens against ticker, canonical sym, product, and full/short expiry dates ("29", "22", "nifty 29", "reliance", "dec"). */
export function matchesPositionQuery(query: string, ticker: string, sym?: string, product?: string, expiry?: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const exp = inferExpiry(expiry, sym, ticker);
  const parts = [ticker, sym ?? '', product ?? ''];
  if (exp) {
    const yr = exp.slice(0, 4);
    const yy = exp.slice(2, 4);
    const mm = exp.slice(5, 7);
    const dd = exp.slice(8, 10);
    const dayNum = String(Number(dd));
    const mi = Number(mm) - 1;
    const ms = MONTH_SHORT[mi] ?? '';
    const mf = MONTH_FULL[mi] ?? '';
    parts.push(exp, dd, dayNum, `${dayNum} ${ms} ${yr}`, `${dayNum} ${ms} ${yy}`, `${dd}${ms}${yy}`, `${dd}${ms}${yr}`, `${dd}/${mm}/${yr}`, `${dd}-${mm}-${yr}`, ms, mf, yr);
  }
  const haystack = parts.join(' ').toLowerCase();
  return tokens.every((t) => haystack.includes(t));
}

interface PosTicket {
  pos: BrokerPosition;
  symId: string | undefined;
  action: 'EXIT' | 'ADD';
  side: 'BUY' | 'SELL';
  qty: number;
  lot: number;
  product: 'DELIVERY' | 'INTRADAY';
  type: 'MARKET' | 'LIMIT';
  limit: string;
  limitEdited: boolean;
}

/** Resolve broker symbol IDs only for open positions that the server did not already enrich with `p.sym`. */
function usePositionQuotes(positions: BrokerPosition[] | null): Map<string, HubSymbol> {
  const [resolved, setResolved] = useState<Map<string, HubSymbol>>(() => new Map());
  const triedRef = useRef<Set<string>>(new Set());
  const lastEpochRef = useRef<number>(-1);
  const epoch = brokerEpoch.value;

  if (lastEpochRef.current !== epoch) {
    lastEpochRef.current = epoch;
    triedRef.current = new Set();
  }

  const missingKey = (positions ?? [])
    .filter((p) => p.qty !== 0 && !p.sym)
    .map((p) => p.ticker)
    .sort()
    .join('|');

  useEffect(() => {
    if (!missingKey) return;
    let alive = true;
    const missing = [...new Set(missingKey.split('|').filter((tk) => tk && !triedRef.current.has(tk) && !resolved.has(tk)))];
    if (missing.length === 0) return;

    for (const tk of missing) triedRef.current.add(tk);

    void (async () => {
      const found = new Map<string, HubSymbol>();
      for (const tk of missing) {
        if (!alive) break;
        try {
          const hits = await data.india.client.json<HubSymbol[]>(`/api/in/search?q=${encodeURIComponent(tk)}&limit=8&scope=in`);
          const exact =
            hits.find((h: HubSymbol) => h.ticker.toUpperCase() === tk.toUpperCase()) ??
            hits.find((h: HubSymbol) => (h.id.split(':')[1] ?? '').toUpperCase() === tk.toUpperCase()) ??
            hits[0];
          if (exact) found.set(tk, exact);
        } catch {
          /* broker not ready or search unavailable */
        }
      }
      if (!alive || found.size === 0) return;
      setResolved((prev) => {
        const next = new Map(prev);
        for (const [k, v] of found) next.set(k, v);
        return next;
      });
    })();

    return () => {
      alive = false;
    };
  }, [missingKey, epoch]);

  return resolved;
}

/** Live broker positions component used in BOTH Trader Mode (web & mobile) and Sidebar Positions tab. */
export function LivePositions() {
  const live = livePositions.value;
  const err = liveListError.value;
  const lp = lastPrices.value;
  const epoch = brokerEpoch.value;
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [ticket, setTicket] = useState<PosTicket | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [query, setQuery] = useState('');
  const resolved = usePositionQuotes(live);

  const activeAcct = getSelectedAccount();
  const orderedAccts = getOrderedAccounts();

  // Fetch & keep live positions refreshed while visible
  const refreshNow = async (): Promise<void> => {
    setRefreshing(true);
    try {
      const targetId = getSelectedAccount()?.id;
      await refreshTradeStatus(targetId);
      await refreshLiveLists(targetId);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void refreshNow();
    const id = setInterval(() => {
      if (!document.hidden) void refreshLiveLists(getSelectedAccount()?.id);
    }, 10_000);
    return () => clearInterval(id);
  }, [epoch, activeAcct?.id]);

  const symIdOf = (p: BrokerPosition): string | undefined => p.sym ?? resolved.get(p.ticker)?.id;

  // Build a stable string key so live tick subscriptions never tear down & flicker on poll refreshes
  const symIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const p of live ?? []) {
      if (p.qty === 0) continue;
      const id = p.sym ?? resolved.get(p.ticker)?.id;
      if (id) ids.add(id);
    }
    return [...ids].sort().join('|');
  }, [live, resolved]);

  // Subscribe ticks directly into global `lastPrices` so LTP/P&L update live in real time
  useEffect(() => {
    if (!symIdsKey) return;
    const ids = symIdsKey.split('|').filter(Boolean);
    const offs: (() => void)[] = [];
    for (const id of ids) {
      void data.india.client
        .json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(id)}`)
        .then((r) => {
          if (Number.isFinite(r.ltp) && r.ltp > 0 && lastPrices.peek()[id] !== r.ltp) {
            lastPrices.value = { ...lastPrices.peek(), [id]: r.ltp };
          }
        })
        .catch(() => undefined);
      offs.push(
        data.india.client.subscribeTicks(id, (t) => {
          if (Number.isFinite(t.ltp) && t.ltp > 0 && lastPrices.peek()[id] !== t.ltp) {
            lastPrices.value = { ...lastPrices.peek(), [id]: t.ltp };
          }
        }),
      );
    }
    return () => {
      for (const off of offs) off();
    };
  }, [symIdsKey, epoch]);

  // Esc closes the compact Cut/Add popup
  useEffect(() => {
    if (!ticket) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setTicket(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [ticket]);

  const ltpOf = (p: BrokerPosition): number | undefined => {
    const id = symIdOf(p);
    if (id) {
      const s = lp[id];
      if (s !== undefined && s > 0) return s;
    }
    return p.ltp !== undefined && p.ltp > 0 ? p.ltp : undefined;
  };
  const pnlOf = (p: BrokerPosition): number | undefined => {
    if (p.qty === 0) return p.pnl;
    const ltp = ltpOf(p);
    if (ltp !== undefined && p.avgPrice > 0) return (ltp - p.avgPrice) * p.qty;
    return p.pnl;
  };

  const allSorted = useMemo(() => sortBrokerPositions(live ?? []), [live]);
  const allOpen = allSorted.filter((p) => p.qty !== 0);
  const allClosed = allSorted.filter((p) => p.qty === 0);
  const openPos = allOpen.filter((p) => matchesPositionQuery(query, p.ticker, symIdOf(p), p.product, p.expiry));
  const closedPos = allClosed.filter((p) => matchesPositionQuery(query, p.ticker, symIdOf(p), p.product, p.expiry));
  const totalOpenPnl = allOpen.reduce((acc, p) => acc + (pnlOf(p) ?? 0), 0);
  const hasAnyPnl = allOpen.some((p) => pnlOf(p) !== undefined);
  const hasFilter = query.trim().length > 0;

  const openTicket = (pos: BrokerPosition, action: 'EXIT' | 'ADD'): void => {
    const symId = symIdOf(pos);
    const fallbackSym = resolved.get(pos.ticker);
    const lot = pos.lotSize && pos.lotSize > 0 ? pos.lotSize : fallbackSym?.lotSize && fallbackSym.lotSize > 0 ? fallbackSym.lotSize : 1;
    const ltp = ltpOf(pos);
    const side: 'BUY' | 'SELL' = action === 'EXIT' ? (pos.qty < 0 ? 'BUY' : 'SELL') : pos.qty < 0 ? 'SELL' : 'BUY';
    const qty = action === 'EXIT' ? Math.abs(pos.qty) : lot;
    setTicket({
      pos,
      symId,
      action,
      side,
      qty,
      lot,
      product: mapProduct(pos.product),
      type: 'MARKET',
      limit: ltp && ltp > 0 ? roundTick(ltp).toFixed(2) : '',
      limitEdited: false,
    });
  };

  const submitTicket = async (): Promise<void> => {
    if (!ticket || busy) return;
    setBusy(true);
    try {
      let symId = ticket.symId ?? symIdOf(ticket.pos);
      if (!symId) {
        const hits = await data.india.client.json<HubSymbol[]>(`/api/in/search?q=${encodeURIComponent(ticket.pos.ticker)}&limit=8&scope=in`);
        symId = (
          hits.find((h: HubSymbol) => h.ticker.toUpperCase() === ticket.pos.ticker.toUpperCase()) ??
          hits.find((h: HubSymbol) => (h.id.split(':')[1] ?? '').toUpperCase() === ticket.pos.ticker.toUpperCase()) ??
          hits[0]
        )?.id;
      }
      if (!symId) {
        toast('Contract not found', `Could not match ${ticket.pos.ticker} in broker symbol list.`, 'warn', 8000);
        return;
      }
      const targetAcc = getSelectedAccount();
      const targetId = targetAcc?.id;
      const st = await refreshTradeStatus(targetId);
      if (!st?.enabled) {
        toast('Live trading unavailable', 'Live orders are switched off on this server.', 'warn', 8000);
        return;
      }
      if (!st.networkReady) {
        toast('Static IP required', st.networkMessage ?? 'Configure your static IP in Connect.', 'warn', 8000);
        return;
      }
      if (!st.armed) await tradeApi.arm(true, true, targetId);
      let price: number;
      if (ticket.type === 'LIMIT') {
        const live = ltpOf(ticket.pos);
        const raw = !ticket.limitEdited && live && live > 0 ? roundTick(live).toFixed(2) : ticket.limit;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          toast('Invalid limit price', 'Enter a limit price above 0.', 'warn', 6000);
          return;
        }
        price = roundTick(parsed);
      } else {
        const tk = data.india.client.tickOf(symId);
        let ltp = tk && Date.now() - tk.at <= 3_000 ? ltpOf(ticket.pos) : undefined;
        if (!ltp || !(ltp > 0)) {
          try {
            const q = await data.india.client.json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(symId)}&fresh=1`);
            if (Number.isFinite(q.ltp) && q.ltp > 0) ltp = q.ltp;
          } catch {
            /* fall back to latest known price below */
          }
        }
        if (!ltp || !(ltp > 0)) ltp = ltpOf(ticket.pos);
        if (!ltp || !(ltp > 0)) {
          toast('No live price', 'Switch to L (Limit) and enter a price.', 'warn', 7000);
          return;
        }
        price = roundTick(ltp);
      }
      await tradeApi.place({ sym: symId, side: ticket.side, qty: ticket.qty, price, product: ticket.product }, targetId);
      toast(
        `${ticket.action === 'EXIT' ? 'Exit' : 'Add'} order sent${targetAcc?.label ? ` · ${targetAcc.label}` : ''}`,
        `${ticket.side} ${ticket.qty} ${ticket.pos.ticker} @ ₹${formatPrice(price, 2)}`,
        'info',
        7000,
      );
      setTicket(null);
      void refreshLiveLists(targetId);
    } catch (e) {
      toast('Order failed', errText(e), 'error', 8000);
    } finally {
      setBusy(false);
    }
  };

  const connected = data.personal.state.phase === 'connected' || orderedAccts.length > 0;
  const brokerLabel = activeAcct?.label ?? (connected ? data.personal.state.broker : tradeStatus.value?.broker);

  return (
    <div class="lp-wrap" data-testid="tm-live-positions-wrap">
      {orderedAccts.length > 1 ? (
        <div class="lp-acct-bar">
          <select
            class="select lp-acct-sel"
            aria-label="Broker account"
            data-testid="lp-account-select"
            value={activeAcct?.id ?? orderedAccts[0]?.id ?? ''}
            onChange={(e) => {
              const id = (e.currentTarget as HTMLSelectElement).value;
              const hit = connectedAccounts.value.find((a) => a.id === id);
              if (hit) setSelectedAccount(hit);
            }}
          >
            {orderedAccts.map((a) => (
              <option key={a.id ?? a.label} value={a.id ?? ''}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div class="lp-head">
        <div class="lp-summary">
          <span class="lp-k">Broker P&amp;L</span>
          <b class={`num ${tone(hasAnyPnl ? totalOpenPnl : undefined)}`} data-testid="lp-total-pnl">
            {allOpen.length === 0 ? '–' : hasAnyPnl ? signed(totalOpenPnl) : '–'}
          </b>
          {brokerLabel ? <span class="lp-broker">{brokerLabel}</span> : null}
        </div>
        <div class="lp-search">
          <Search size={12} class="lp-search-ic" />
          <input
            type="search"
            value={query}
            placeholder="Search NIFTY, 29, 22…"
            aria-label="Search positions"
            data-testid="lp-search"
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
          />
          {query ? (
            <button type="button" class="lp-search-x" aria-label="Clear search" onClick={() => setQuery('')}>
              <X size={11} />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          class={`btn sm lp-ref${refreshing ? ' spin' : ''}`}
          title="Refresh broker positions"
          data-testid="lp-refresh"
          onClick={() => void refreshNow()}
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {!connected && live === null ? (
        <div class="tw-empty" data-testid="lp-not-connected">
          Connect your broker (Kotak Neo, Angel One, Upstox, Groww) to see and manage running positions here.
        </div>
      ) : err && live === null ? (
        <div class="tw-empty" data-testid="lp-error">
          {err}
        </div>
      ) : live === null ? (
        <div class="tw-empty">
          <span class="spinner" />
        </div>
      ) : allOpen.length === 0 && allClosed.length === 0 ? (
        <div class="tw-empty" data-testid="lp-empty">
          No positions at your broker today.
        </div>
      ) : openPos.length === 0 && closedPos.length === 0 ? (
        <div class="tw-empty" data-testid="lp-no-match">
          No positions match “{query.trim()}”.
        </div>
      ) : (
        <div class="lp-list">
          {openPos.map((p) => {
            const ltp = ltpOf(p);
            const pnl = pnlOf(p);
            const isShort = p.qty < 0;
            const expTag = shortExpiry(inferExpiry(p.expiry, symIdOf(p), p.ticker));
            return (
              <div key={`${p.ticker}:${p.product ?? ''}:${p.sym ?? ''}`} class="lp-row" data-testid={`lp-row-${p.ticker}`}>
                <div class="lp-top">
                  <div class="lp-name">
                    <span class={`sp-side ${isShort ? 'sell' : 'buy'}`}>{isShort ? 'SHORT' : 'LONG'}</span>
                    <b title={p.sym ? `${p.ticker} · ${p.sym}` : p.ticker}>{p.ticker}</b>
                    {expTag ? <span class="lp-exp">{expTag}</span> : null}
                    {p.product ? <span class="lp-prod">{p.product}</span> : null}
                  </div>
                  <div class={`lp-pnl num ${tone(pnl)}`}>{pnl !== undefined ? signed(pnl) : '–'}</div>
                </div>
                <div class="lp-bot">
                  <div class="lp-meta num">
                    <span>
                      Qty <b class={isShort ? 'down' : 'up'}>{p.qty}</b>
                    </span>
                    <span>
                      Avg <b>{inr(p.avgPrice)}</b>
                    </span>
                    <span>
                      LTP <b>{ltp !== undefined ? inr(ltp) : '–'}</b>
                    </span>
                  </div>
                  <div class="lp-acts">
                    <button
                      type="button"
                      class="lp-btn add"
                      data-testid={`lp-add-${p.ticker}`}
                      onClick={() => openTicket(p, 'ADD')}
                      title={`Add to ${p.ticker}`}
                    >
                      + Add
                    </button>
                    <button
                      type="button"
                      class="lp-btn exit"
                      data-testid={`lp-exit-${p.ticker}`}
                      onClick={() => openTicket(p, 'EXIT')}
                      title={`Exit / Cut ${p.ticker}`}
                    >
                      Exit
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {closedPos.length > 0 ? (
            <div class="lp-closed-sec">
              <button type="button" class="lp-closed-tog" onClick={() => setShowClosed((v) => !v)}>
                {showClosed || hasFilter ? '▾' : '▸'} Closed today ({closedPos.length})
              </button>
              {showClosed || hasFilter
                ? closedPos.map((p) => {
                    const pnl = pnlOf(p);
                    const expTag = shortExpiry(inferExpiry(p.expiry, symIdOf(p), p.ticker));
                    return (
                      <div key={`c:${p.ticker}:${p.product ?? ''}:${p.sym ?? ''}`} class="lp-row closed">
                        <div class="lp-top">
                          <div class="lp-name">
                            <span class="lp-prod">CLOSED</span>
                            <b title={p.sym ? `${p.ticker} · ${p.sym}` : p.ticker}>{p.ticker}</b>
                            {expTag ? <span class="lp-exp">{expTag}</span> : null}
                          </div>
                          <div class={`lp-pnl num ${tone(pnl)}`}>{pnl !== undefined ? signed(pnl) : '–'}</div>
                        </div>
                        <div class="lp-meta num">
                          <span>Qty 0</span>
                          <span>Avg {inr(p.avgPrice)}</span>
                        </div>
                      </div>
                    );
                  })
                : null}
            </div>
          ) : null}
        </div>
      )}

      {/* Compact bottom-right Exit / Add order popup */}
      {ticket ? (
        <div class="side-pop lp-pop" role="dialog" aria-label={`${ticket.action === 'EXIT' ? 'Exit' : 'Add'} ${ticket.pos.ticker}`} data-testid="lp-order-pop">
          <div class="sp-head">
            <div class="sp-title-wrap">
              <div class="sp-title">
                <span class={`sp-side ${ticket.side === 'BUY' ? 'buy' : 'sell'}`}>{ticket.side}</span>
                <span>{ticket.pos.ticker}</span>
              </div>
              <div class="sp-sub">
                {ticket.action === 'EXIT' ? 'Cut / exit running broker position' : 'Add to running broker position'} · Open {ticket.pos.qty}
              </div>
            </div>
            <button type="button" class="ibtn sp-close" aria-label="Close" onClick={() => setTicket(null)}>
              <X size={16} />
            </button>
          </div>
          <div class="sp-controls">
            <label class="sp-field">
              <span>Product</span>
              <select
                class="select"
                value={ticket.product}
                onChange={(e) => setTicket({ ...ticket, product: (e.currentTarget as HTMLSelectElement).value as 'DELIVERY' | 'INTRADAY' })}
              >
                <option value="DELIVERY">NRML</option>
                <option value="INTRADAY">MIS</option>
              </select>
            </label>
            <div class="sp-field">
              <span>Order Type</span>
              <div class="sp-type-seg">
                <button type="button" class={ticket.type === 'MARKET' ? 'on' : ''} onClick={() => setTicket({ ...ticket, type: 'MARKET' })}>
                  MKT
                </button>
                <button
                  type="button"
                  class={ticket.type === 'LIMIT' ? 'on' : ''}
                  onClick={() => {
                    const ltp = ltpOf(ticket.pos);
                    setTicket({ ...ticket, type: 'LIMIT', limitEdited: false, limit: ltp ? roundTick(ltp).toFixed(2) : '' });
                  }}
                >
                  L
                </button>
              </div>
            </div>
          </div>
          <div class="sp-leg">
            <div class="sp-leg-main">
              <div class="sp-leg-info">
                <div class="sp-leg-top">
                  <b>{ticket.qty} qty</b>
                  {ticket.lot > 1 ? <span class="muted">({ticket.qty / ticket.lot} lot{ticket.qty / ticket.lot === 1 ? '' : 's'})</span> : null}
                </div>
                <div class="sp-leg-sub num">LTP {ltpOf(ticket.pos) !== undefined ? `₹${formatPrice(ltpOf(ticket.pos), 2)}` : '–'}</div>
              </div>
              <div class="sp-stepper">
                <button
                  type="button"
                  class="sp-step"
                  disabled={ticket.qty <= ticket.lot || busy}
                  onClick={() => setTicket({ ...ticket, qty: Math.max(ticket.lot, ticket.qty - ticket.lot) })}
                >
                  <Minus size={12} />
                </button>
                <input
                  type="number"
                  class="sp-lots-in num"
                  min={ticket.lot}
                  step={ticket.lot}
                  value={String(ticket.qty)}
                  onInput={(e) => {
                    const v = Math.floor(Number((e.currentTarget as HTMLInputElement).value));
                    if (Number.isFinite(v) && v >= 1) setTicket({ ...ticket, qty: v });
                  }}
                />
                <button type="button" class="sp-step" disabled={busy} onClick={() => setTicket({ ...ticket, qty: ticket.qty + ticket.lot })}>
                  <Plus size={12} />
                </button>
              </div>
            </div>
            {ticket.type === 'LIMIT' ? (
              <div class="sp-limit-row">
                <label>Limit Price ₹</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.05"
                  class="input sp-limit-in num"
                  value={!ticket.limitEdited && ltpOf(ticket.pos) ? roundTick(ltpOf(ticket.pos)!).toFixed(2) : ticket.limit}
                  onInput={(e) => setTicket({ ...ticket, limitEdited: true, limit: (e.currentTarget as HTMLInputElement).value })}
                />
                {ltpOf(ticket.pos) ? (
                  <button type="button" class="btn sm sp-ltp-btn" onClick={() => setTicket({ ...ticket, limitEdited: false, limit: roundTick(ltpOf(ticket.pos)!).toFixed(2) })}>
                    LTP
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {orderedAccts.length > 0 ? (
            <label class="sp-field sp-acct">
              <span>Broker Account</span>
              <select
                class="select"
                value={activeAcct?.id ?? orderedAccts[0]?.id ?? ''}
                disabled={busy}
                data-testid="lp-pop-account"
                onChange={(e) => {
                  const id = (e.currentTarget as HTMLSelectElement).value;
                  const hit = connectedAccounts.value.find((a) => a.id === id);
                  if (hit) setSelectedAccount(hit);
                }}
              >
                {orderedAccts.map((a) => (
                  <option key={a.id ?? a.label} value={a.id ?? ''}>
                    {a.label}
                    {a.tradeSupported === false ? ' (data only)' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div class="sp-foot">
            <button type="button" class="btn sp-clear" onClick={() => setTicket(null)}>
              Cancel
            </button>
            <button type="button" class="btn sp-place" disabled={busy} onClick={() => void submitTicket()}>
              {busy ? 'Sending…' : `${ticket.action === 'EXIT' ? 'Exit' : 'Add'} ${ticket.side} ${ticket.qty}`}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Right-sidebar Positions tab (replaces Alerts tab — Alerts stays on the top bar bell icon). */
export function SidebarPositions() {
  const connected = data.personal.state.phase === 'connected';
  const [view, setView] = useState<'broker' | 'paper'>(() => (connected || tradeMode.value === 'live' ? 'broker' : 'paper'));
  const [paperQuery, setPaperQuery] = useState('');
  void paperTick.value;
  void liveOrders.value;
  const lp = lastPrices.value;
  const paperPos = [...paperBook.state.positions].sort((a, b) => a.sym.localeCompare(b.sym));
  const filteredPaper = paperPos.filter((p) => matchesPositionQuery(paperQuery, p.sym.split(':')[1] ?? p.sym, p.sym, 'DELIVERY'));
  const paperPnl = paperPos.reduce((acc, p) => {
    const px = lp[p.sym];
    return acc + (px !== undefined ? (px - p.avg) * p.qty : 0);
  }, 0);

  return (
    <div class="sb-pos" data-testid="sidebar-positions">
      <div class="sb-pos-bar">
        <div class="seg sm" role="tablist" aria-label="Positions source">
          <button type="button" role="tab" aria-selected={view === 'broker'} class={view === 'broker' ? 'on' : ''} onClick={() => setView('broker')}>
            Broker
          </button>
          <button type="button" role="tab" aria-selected={view === 'paper'} class={view === 'paper' ? 'on' : ''} onClick={() => setView('paper')}>
            Paper{paperPos.length ? ` (${paperPos.length})` : ''}
          </button>
        </div>
      </div>
      {view === 'broker' ? (
        <LivePositions />
      ) : (
        <div class="lp-wrap">
          <div class="lp-head">
            <div class="lp-summary">
              <span class="lp-k">Paper P&amp;L</span>
              <b class={`num ${tone(paperPos.length ? paperPnl : undefined)}`}>{paperPos.length ? signed(paperPnl) : '–'}</b>
            </div>
            <div class="lp-search">
              <Search size={12} class="lp-search-ic" />
              <input
                type="search"
                value={paperQuery}
                placeholder="Search NIFTY, 29, 22…"
                aria-label="Search paper positions"
                data-testid="lp-paper-search"
                onInput={(e) => setPaperQuery((e.currentTarget as HTMLInputElement).value)}
              />
              {paperQuery ? (
                <button type="button" class="lp-search-x" aria-label="Clear search" onClick={() => setPaperQuery('')}>
                  <X size={11} />
                </button>
              ) : null}
            </div>
          </div>
          {paperPos.length === 0 ? (
            <div class="tw-empty">No open paper positions.</div>
          ) : filteredPaper.length === 0 ? (
            <div class="tw-empty">No paper positions match “{paperQuery.trim()}”.</div>
          ) : (
            <div class="lp-list">
              {filteredPaper.map((p) => {
                const ltp = lp[p.sym];
                const pnl = ltp !== undefined ? (ltp - p.avg) * p.qty : undefined;
                const isShort = p.qty < 0;
                const ticker = p.sym.split(':')[1] ?? p.sym;
                const expTag = shortExpiry(inferExpiry(undefined, p.sym, ticker));
                return (
                  <div key={p.sym} class="lp-row">
                    <div class="lp-top">
                      <div class="lp-name">
                        <span class={`sp-side ${isShort ? 'sell' : 'buy'}`}>{isShort ? 'SHORT' : 'LONG'}</span>
                        <b>{ticker}</b>
                        {expTag ? <span class="lp-exp">{expTag}</span> : null}
                      </div>
                      <div class={`lp-pnl num ${tone(pnl)}`}>{pnl !== undefined ? signed(pnl) : '–'}</div>
                    </div>
                    <div class="lp-bot">
                      <div class="lp-meta num">
                        <span>
                          Qty <b class={isShort ? 'down' : 'up'}>{p.qty}</b>
                        </span>
                        <span>
                          Avg <b>{inr(p.avg)}</b>
                        </span>
                        <span>
                          LTP <b>{ltp !== undefined ? inr(ltp) : '–'}</b>
                        </span>
                      </div>
                      <div class="lp-acts">
                        <button
                          type="button"
                          class="lp-btn exit"
                          onClick={() => {
                            if (ltp === undefined) {
                              toast('No price yet', 'Wait for a quote before exiting.', 'warn');
                              return;
                            }
                            const r = paperBook.placeMany([
                              { req: { sym: p.sym, side: isShort ? 'BUY' : 'SELL', qty: Math.abs(p.qty), price: 0, product: 'DELIVERY' as const, type: 'MARKET' as const }, last: ltp },
                            ]);
                            if (r.ok) toast('Paper position exited', ticker);
                            else toast('Exit failed', r.message, 'warn');
                          }}
                        >
                          Exit
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
