// Live broker positions (Kotak Neo, Angel One, Upstox, Groww) + Sidebar Positions panel.
// Shows ALL running broker positions with live LTP, live P&L, Cut/Exit and Add buttons (compact bottom-right popup).
// Closed-today (qty === 0) positions appear cleanly below. Works in both Trader Mode (web & mobile) and Sidebar tab.

import { useEffect, useState } from 'preact/hooks';
import { Minus, Plus, RefreshCw, X } from 'lucide-preact';
import type { BrokerPosition, HubSymbol } from '../../shared/protocol';
import { formatPrice } from '../chart/format';
import { brokerEpoch, data, toast } from './store';
import {
  errText,
  lastPrices,
  liveListError,
  liveOrders,
  livePositions,
  paperBook,
  paperTick,
  refreshLiveLists,
  refreshTradeStatus,
  tradeApi,
  tradeMode,
  tradeStatus,
} from './trade';

const inr = (n: number, d = 2): string => n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '–' : `${n > 0 ? '+' : n < 0 ? '−' : ''}₹${inr(Math.abs(n), 0)}`);
const tone = (n: number | undefined): string => (n === undefined || n === 0 ? '' : n > 0 ? 'up' : 'down');
const roundTick = (n: number, tick = 0.05): number => Number((Math.round(n / tick) * tick).toFixed(2));
const mapProduct = (p?: string): 'DELIVERY' | 'INTRADAY' => (p && /MIS|INTRA|I$/i.test(p) ? 'INTRADAY' : 'DELIVERY');

interface PosTicket {
  pos: BrokerPosition;
  sym: HubSymbol | undefined;
  action: 'EXIT' | 'ADD';
  side: 'BUY' | 'SELL';
  qty: number;
  lot: number;
  product: 'DELIVERY' | 'INTRADAY';
  type: 'MARKET' | 'LIMIT';
  limit: string;
}

/** Resolve broker symbol IDs for open broker positions so LTP and P&L stay fresh even outside the active option chain. */
function usePositionQuotes(positions: BrokerPosition[] | null): Map<string, HubSymbol> {
  const [resolved, setResolved] = useState<Map<string, HubSymbol>>(() => new Map());
  const epoch = brokerEpoch.value;

  const tickersKey = (positions ?? [])
    .filter((p) => p.qty !== 0)
    .map((p) => p.ticker)
    .sort()
    .join('|');

  useEffect(() => {
    if (!tickersKey) return;
    let alive = true;
    const tickers = tickersKey.split('|').filter(Boolean);
    const missing = tickers.filter((tk) => !resolved.has(tk));
    if (missing.length === 0) return;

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
  }, [tickersKey, epoch]);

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
  const resolved = usePositionQuotes(live);

  // Fetch & keep live positions refreshed while visible
  const refreshNow = async (): Promise<void> => {
    setRefreshing(true);
    try {
      await refreshTradeStatus();
      await refreshLiveLists();
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void refreshNow();
    const id = setInterval(() => {
      if (!document.hidden) void refreshLiveLists();
    }, 10_000);
    return () => clearInterval(id);
  }, [epoch]);

  // Also subscribe ticks directly into global `lastPrices` so LTP/P&L update live in real time
  useEffect(() => {
    const offs: (() => void)[] = [];
    for (const sym of resolved.values()) {
      void data.india.client
        .json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(sym.id)}`)
        .then((r) => {
          if (Number.isFinite(r.ltp) && r.ltp > 0) {
            lastPrices.value = { ...lastPrices.peek(), [sym.id]: r.ltp };
          }
        })
        .catch(() => undefined);
      offs.push(
        data.india.client.subscribeTicks(sym.id, (t) => {
          if (Number.isFinite(t.ltp) && t.ltp > 0 && lastPrices.peek()[sym.id] !== t.ltp) {
            lastPrices.value = { ...lastPrices.peek(), [sym.id]: t.ltp };
          }
        }),
      );
    }
    return () => {
      for (const off of offs) off();
    };
  }, [resolved]);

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
    const sym = resolved.get(p.ticker);
    if (sym) {
      const s = lp[sym.id];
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

  const all = live ?? [];
  const openPos = all.filter((p) => p.qty !== 0);
  const closedPos = all.filter((p) => p.qty === 0);
  const totalOpenPnl = openPos.reduce((acc, p) => acc + (pnlOf(p) ?? 0), 0);
  const hasAnyPnl = openPos.some((p) => pnlOf(p) !== undefined);

  const openTicket = (pos: BrokerPosition, action: 'EXIT' | 'ADD'): void => {
    const sym = resolved.get(pos.ticker);
    const lot = sym?.lotSize && sym.lotSize > 0 ? sym.lotSize : 1;
    const ltp = ltpOf(pos);
    const side: 'BUY' | 'SELL' = action === 'EXIT' ? (pos.qty < 0 ? 'BUY' : 'SELL') : pos.qty < 0 ? 'SELL' : 'BUY';
    const qty = action === 'EXIT' ? Math.abs(pos.qty) : lot;
    setTicket({
      pos,
      sym,
      action,
      side,
      qty,
      lot,
      product: mapProduct(pos.product),
      type: 'MARKET',
      limit: ltp && ltp > 0 ? roundTick(ltp).toFixed(2) : '',
    });
  };

  const submitTicket = async (): Promise<void> => {
    if (!ticket || busy) return;
    setBusy(true);
    try {
      const sym =
        ticket.sym ??
        (await data.india.client.json<HubSymbol[]>(`/api/in/search?q=${encodeURIComponent(ticket.pos.ticker)}&limit=5&scope=in`)).find(
          (h: HubSymbol) => h.ticker.toUpperCase() === ticket.pos.ticker.toUpperCase(),
        );
      if (!sym) {
        toast('Contract not found', `Could not match ${ticket.pos.ticker} in broker symbol list.`, 'warn', 8000);
        return;
      }
      const st = await refreshTradeStatus();
      if (!st?.enabled) {
        toast('Live trading unavailable', 'Live orders are switched off on this server.', 'warn', 8000);
        return;
      }
      if (!st.networkReady) {
        toast('Static IP required', st.networkMessage ?? 'Configure your static IP in Connect.', 'warn', 8000);
        return;
      }
      if (!st.armed) await tradeApi.arm(true, true);
      let price: number;
      if (ticket.type === 'LIMIT') {
        const parsed = Number(ticket.limit);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          toast('Invalid limit price', 'Enter a limit price above 0.', 'warn', 6000);
          return;
        }
        price = roundTick(parsed);
      } else {
        const ltp = ltpOf(ticket.pos);
        if (!ltp || !(ltp > 0)) {
          toast('No live price', 'Switch to L (Limit) and enter a price.', 'warn', 7000);
          return;
        }
        price = roundTick(ltp);
      }
      await tradeApi.place({ sym: sym.id, side: ticket.side, qty: ticket.qty, price, product: ticket.product });
      toast(
        `${ticket.action === 'EXIT' ? 'Exit' : 'Add'} order sent`,
        `${ticket.side} ${ticket.qty} ${ticket.pos.ticker} @ ₹${formatPrice(price, 2)}`,
        'info',
        7000,
      );
      setTicket(null);
      void refreshLiveLists();
    } catch (e) {
      toast('Order failed', errText(e), 'error', 8000);
    } finally {
      setBusy(false);
    }
  };

  const connected = data.personal.state.phase === 'connected';
  const brokerLabel = connected ? data.personal.state.broker : tradeStatus.value?.broker;

  return (
    <div class="lp-wrap" data-testid="tm-live-positions-wrap">
      <div class="lp-head">
        <div class="lp-summary">
          <span class="lp-k">Broker P&amp;L</span>
          <b class={`num ${tone(hasAnyPnl ? totalOpenPnl : undefined)}`} data-testid="lp-total-pnl">
            {openPos.length === 0 ? '–' : hasAnyPnl ? signed(totalOpenPnl) : '–'}
          </b>
          {brokerLabel ? <span class="lp-broker">{brokerLabel}</span> : null}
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
      ) : openPos.length === 0 && closedPos.length === 0 ? (
        <div class="tw-empty" data-testid="lp-empty">
          No positions at your broker today.
        </div>
      ) : (
        <div class="lp-list">
          {openPos.map((p) => {
            const ltp = ltpOf(p);
            const pnl = pnlOf(p);
            const isShort = p.qty < 0;
            return (
              <div key={`${p.ticker}:${p.product ?? ''}`} class="lp-row" data-testid={`lp-row-${p.ticker}`}>
                <div class="lp-top">
                  <div class="lp-name">
                    <span class={`sp-side ${isShort ? 'sell' : 'buy'}`}>{isShort ? 'SHORT' : 'LONG'}</span>
                    <b>{p.ticker}</b>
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
                {showClosed ? '▾' : '▸'} Closed today ({closedPos.length})
              </button>
              {showClosed
                ? closedPos.map((p) => {
                    const pnl = pnlOf(p);
                    return (
                      <div key={`c:${p.ticker}:${p.product ?? ''}`} class="lp-row closed">
                        <div class="lp-top">
                          <div class="lp-name">
                            <span class="lp-prod">CLOSED</span>
                            <b>{p.ticker}</b>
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
                    setTicket({ ...ticket, type: 'LIMIT', limit: ticket.limit || (ltp ? roundTick(ltp).toFixed(2) : '') });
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
                  value={ticket.limit}
                  onInput={(e) => setTicket({ ...ticket, limit: (e.currentTarget as HTMLInputElement).value })}
                />
                {ltpOf(ticket.pos) ? (
                  <button type="button" class="btn sm sp-ltp-btn" onClick={() => setTicket({ ...ticket, limit: roundTick(ltpOf(ticket.pos)!).toFixed(2) })}>
                    LTP
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {ticket.type === 'MARKET' ? <div class="sp-note">Live MKT sends marketable limit at current LTP.</div> : null}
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
  void paperTick.value;
  void liveOrders.value;
  const lp = lastPrices.value;
  const paperPos = paperBook.state.positions;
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
          </div>
          {paperPos.length === 0 ? (
            <div class="tw-empty">No open paper positions.</div>
          ) : (
            <div class="lp-list">
              {paperPos.map((p) => {
                const ltp = lp[p.sym];
                const pnl = ltp !== undefined ? (ltp - p.avg) * p.qty : undefined;
                const isShort = p.qty < 0;
                const ticker = p.sym.split(':')[1] ?? p.sym;
                return (
                  <div key={p.sym} class="lp-row">
                    <div class="lp-top">
                      <div class="lp-name">
                        <span class={`sp-side ${isShort ? 'sell' : 'buy'}`}>{isShort ? 'SHORT' : 'LONG'}</span>
                        <b>{ticker}</b>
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
