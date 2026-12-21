// Trader Mode: the page that replaces the chart grid with ONE screen for trading options — the chart, the option chain, quick strategies,
// positions, the straddle price, payoff and open-interest levels — arranged the way the trader wants it (see Dock.tsx for the desktop screen
// and PhoneTrader.tsx for the phone). A strip at the top holds what a trader glances at all day: the underlying, its price, the expiry,
// the money straddle and the expected move, PCR, open P&L and the Paper / Live switch.

import { ModeSeg } from './ModeSeg';
import { useEffect, useState } from 'preact/hooks';
import { ChevronDown } from 'lucide-preact';
import { formatPrice } from '../../chart/format';
import { expiryShort, strikeLabel } from '../../data/fno';
import { pcr } from '../../data/oi';
import { summarise } from '../../trader/payoff';
import { planCost, planPayoffLegs, planRequests, type StrategyPlan } from '../../trader/strategy';
import { PHONE_QUERY } from '../phone';
import { Underlyings } from '../fnoShared';
import { dialog, sideTab, toast, useSymbol } from '../store';
import { OrderSheet } from '../Trade.tsx';
import { paperBook, tradeMode } from '../trade';
import { Dialog } from '../ui';
import { PayoffChart } from './charts';
import { RulesRunner } from './Cockpit';
import { Dock } from './Dock';
import { inr, inr2, signed, signedPct, tone } from './fmt';
import { PhoneTrader } from './PhoneTrader';
import { TraderSession, useOpenPnl, useTrader } from './session';
import { closeTraderDialog, traderOrder, traderReview, type OrderTarget } from './state';

/** true on a phone-sized screen, and follows the window as it changes */
function usePhone(): boolean {
  const q = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_QUERY) : null;
  const [yes, setYes] = useState(!!q?.matches);
  useEffect(() => {
    if (!q) return;
    const on = (): void => setYes(q.matches);
    on();
    q.addEventListener?.('change', on);
    return () => q.removeEventListener?.('change', on);
  }, []);
  return yes;
}

function Strip() {
  const t = useTrader();
  const [pick, setPick] = useState(false);
  const pnl = useOpenPnl();
  const price = t.spot?.ltp ?? t.fut?.ltp;
  const prev = t.spot?.pc ?? t.fut?.pc;
  const chg = price !== undefined && prev ? price - prev : undefined;
  const chgPct = chg !== undefined && prev ? (chg / prev) * 100 : undefined;
  const atmRow = t.atm >= 0 ? t.rows[t.atm] : undefined;
  const ratio = t.oi ? pcr(t.oi.rows) : undefined;
  return (
    <div class="tm-strip" data-testid="tm-strip">
      <button class="tm-under" data-testid="tm-under" onClick={() => setPick(true)} aria-label={`Underlying: ${t.under}. Change it`} title="Choose another underlying">
        <b>{t.under}</b>
        <ChevronDown size={15} />
      </button>
      <div class="tm-px">
        <span class="num big" data-testid="tm-spot">
          {price !== undefined ? formatPrice(price, 2) : '·'}
        </span>
        {chg !== undefined ? (
          <span class={`num ${tone(chg)}`}>
            {chg > 0 ? '+' : chg < 0 ? '−' : ''}
            {Math.abs(chg).toFixed(2)} ({signedPct(chgPct)})
          </span>
        ) : null}
      </div>
      {t.chain ? (
        <label class="tm-exp">
          <span class="sr">Expiry</span>
          <select value={t.chain.expiry} data-testid="tm-expiry" aria-label="Expiry" onChange={(e) => t.setExpiry((e.currentTarget as HTMLSelectElement).value)}>
            {t.chain.expiries.map((x) => (
              <option key={x} value={x}>
                {expiryShort(x)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div class="tm-kv" title="The at-the-money call and put prices added together. Roughly the move the market expects by expiry.">
        <span class="k">
          {atmRow ? <span class="tm-k-strike">{strikeLabel(atmRow.strike)} </span> : null}
          straddle
        </span>
        <span class="v num" data-testid="tm-straddle">
          {t.straddle !== undefined ? inr2(t.straddle) : '·'}
          {t.move ? <span class="muted"> ±{t.move.pct.toFixed(2)}%</span> : null}
        </span>
      </div>
      <div class="tm-kv tm-kv-pcr" title="Put OI ÷ call OI">
        <span class="k">PCR</span>
        <span class="v num">{ratio !== undefined ? ratio.toFixed(2) : '·'}</span>
      </div>
      <div class="tm-kv tm-kv-pnl" title="Open profit and loss of your paper positions in this underlying">
        <span class="k">Open P&amp;L</span>
        <span class={`v num ${tone(pnl.total)}`} data-testid="tm-open-pnl">
          {pnl.n === 0 ? '–' : signed(pnl.total)}
        </span>
      </div>
      <span class="spacer" />
      <div class="tm-strip-mode">
        <ModeSeg ids={{ paper: 'tm-mode-paper', live: 'tm-mode-live' }} />
      </div>
      {pick ? (
        <Dialog title="Choose an underlying" onClose={() => setPick(false)}>
          <div class="oc" data-testid="tm-under-dialog">
            <Underlyings
              onPick={(name) => {
                t.pickUnder(name);
                setPick(false);
              }}
            />
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ dialogs

function OrderDialog({ target }: { target: OrderTarget }) {
  const t = useTrader();
  const sym = useSymbol(target.id);
  const px = t.ltp(target.id);
  return (
    <Dialog side title={`${target.side === 'BUY' ? 'Buy' : 'Sell'} · ${target.label}`} onClose={closeTraderDialog}>
      <div class="tm-order" data-testid="tm-order">
        <div class="d num muted" style="padding:2px 12px 4px">
          lot {target.lot}
          {px !== undefined ? ` · ${formatPrice(px, 2)}` : ''}
        </div>
        <OrderSheet
          sym={sym}
          side={target.side}
          onOpenTrade={() => {
            closeTraderDialog();
            sideTab.value = 'trade';
          }}
        />
      </div>
    </Dialog>
  );
}

function ReviewDialog({ plan }: { plan: StrategyPlan }) {
  const t = useTrader();
  const mode = tradeMode.value;
  const cost = planCost(plan, t.ltp);
  const legs = planPayoffLegs(plan, t.ltp);
  const sum = legs ? summarise(legs) : null;
  const spot = t.spot?.ltp ?? t.fut?.ltp;
  const place = (): void => {
    const r = paperBook.placeMany(planRequests(plan, t.ltp));
    if (r.ok) {
      toast('Paper orders filled', plan.label);
      closeTraderDialog();
    } else toast('Nothing was placed', r.message, 'warn', 9000);
  };
  return (
    <Dialog title={`Review · ${plan.label}`} onClose={closeTraderDialog}>
      <div class="tm-review" data-testid="tm-review">
        <table class="tw-table">
          <thead>
            <tr>
              <th />
              <th>Contract</th>
              <th>Units</th>
              <th>Price</th>
            </tr>
          </thead>
          <tbody>
            {plan.legs.map((l) => (
              <tr key={l.sym}>
                <td class={l.side === 'BUY' ? 'up' : 'down'}>
                  <b>{l.side === 'BUY' ? 'Buy' : 'Sell'}</b>
                </td>
                <td>
                  {strikeLabel(l.strike)} {l.right}
                </td>
                <td class="num">
                  {l.qty} <span class="muted">({l.qty / l.lot} lot{l.qty / l.lot === 1 ? '' : 's'})</span>
                </td>
                <td class="num">{t.ltp(l.sym) !== undefined ? inr2(t.ltp(l.sym)) : '·'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="tw-stats">
          <div class="tw-stat">
            <span class="k">{cost.net !== undefined && cost.net < 0 ? 'You pay' : 'You collect'}</span>
            <span class="v num" data-testid="tm-review-net">
              {cost.net !== undefined ? `₹${inr(Math.abs(cost.net))}` : 'waiting for prices'}
            </span>
          </div>
          <div class="tw-stat" title="Paper only: 12% of the value of every sold strike, with no credit for the bought legs. Your broker’s real margin is lower for hedged positions.">
            <span class="k">Paper margin blocked</span>
            <span class="v num">{cost.margin > 0 ? `≈ ₹${inr(cost.margin)}` : '–'}</span>
          </div>
          {sum ? (
            <>
              <div class="tw-stat">
                <span class="k">Max profit</span>
                <span class="v num up">{sum.maxProfit === null ? 'Unlimited' : signed(sum.maxProfit)}</span>
              </div>
              <div class="tw-stat">
                <span class="k">Max loss</span>
                <span class="v num down">{sum.maxLoss === null ? 'Unlimited' : signed(sum.maxLoss)}</span>
              </div>
              <div class="tw-stat">
                <span class="k">Breakeven</span>
                <span class="v num">{sum.breakevens.length ? sum.breakevens.map((b) => inr(b)).join(' · ') : '–'}</span>
              </div>
            </>
          ) : null}
        </div>
        {legs ? (
          <div class="tm-review-chart">
            <PayoffChart legs={legs} spot={spot} />
          </div>
        ) : null}
        <div class="tw-note">At expiry only. Market orders at the prices shown; all legs go in together or none does.</div>
        <div class="tm-actions">
          {mode === 'paper' ? (
            <button class="btn primary" data-testid="tm-place" disabled={!cost.complete} onClick={place}>
              {cost.complete ? 'Place all legs (Paper)' : 'Waiting for prices…'}
            </button>
          ) : (
            <button class="btn primary" data-testid="tm-to-paper" onClick={() => (tradeMode.value = 'paper')}>
              Several legs at once are Paper only — switch to Paper
            </button>
          )}
          <button class="btn" onClick={closeTraderDialog}>
            Cancel
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function TraderDialogs() {
  const dlg = dialog.value;
  const o = traderOrder.value;
  const r = traderReview.value;
  if (dlg === 'torder' && o) return <OrderDialog target={o} />;
  if (dlg === 'treview' && r) return <ReviewDialog plan={r} />;
  return null;
}

export function TraderPage() {
  const phone = usePhone();
  useEffect(
    () => () => {
      // leaving the page with one of its dialogs open must not leave the app thinking a dialog is open
      if (dialog.peek() === 'torder' || dialog.peek() === 'treview') closeTraderDialog();
    },
    [],
  );
  return (
    <TraderSession>
      <div class={`trader${phone ? ' phone' : ''}`} data-testid="trader-page">
        <Strip />
        {phone ? <PhoneTrader /> : <Dock />}
        <RulesRunner />
        <TraderDialogs />
      </div>
    </TraderSession>
  );
}
