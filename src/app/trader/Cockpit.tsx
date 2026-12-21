// The Positions panel as a cockpit: the open profit and what is left to make on top, every leg with its own four buttons (Exit ½, Exit, +1 lot,
// Roll), an Exit menu that cuts by group (calls, puts, losing, winning, sold, bought) and says when a cut would leave a sold option unprotected,
// a two-tap "Exit all", Undo, and the risk rules. The numbers come from trader/cockpit.ts (pure, unit-tested); the buttons act through actions.ts.
//
// Paper only: the legs are the paper book's. In Live mode the panel lists the broker's positions read-only, because nothing on this screen sends
// a real exit (that is the order sheet's job, one contract at a time).

import { useEffect, useRef, useState } from 'preact/hooks';
import { ChevronDown } from 'lucide-preact';
import { expiryShort, strikeLabel } from '../../data/fno';
import { SCOPES, halfLots, rollOptions, summarize, legsOf, type Leg, type RollOption, type Scope } from '../../trader/cockpit';
import { parseAmount, ruleHit, type Rule } from '../../trader/rules';
import { Popover, usePopover } from '../ui';
import { livePositions, paperBook, paperTick, tradeMode } from '../trade';
import { isPhone } from '../phone';
import { toast } from '../store';
import { addLot, exitGroup, exitHalf, exitLeg, exitPicks, groupInfo, lastAction, rollLeg, undoLast, undoable } from './actions';
import { useSize } from './charts';
import { inr, inr2, lotsOf, signed, tone } from './fmt';
import { useTrader } from './session';
import { ruleOf, setRule } from './state';

/** a button that must be pressed twice within a few seconds: the first press arms it, the second does the thing */
function useArmed(ms = 4000): [boolean, () => void, () => void] {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = (): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return [
    armed,
    () => {
      clear();
      setArmed(true);
      timer.current = setTimeout(() => setArmed(false), ms);
    },
    () => {
      clear();
      setArmed(false);
    },
  ];
}

/** "Exit all": press once to arm, again to do it. Used here and in the phone's bottom bar. */
export function ExitAllButton({ legs, testId, class: cls = 'btn', plain }: { legs: readonly Leg[]; testId: string; class?: string; plain?: boolean }) {
  const t = useTrader();
  const [armed, arm, disarm] = useArmed();
  const n = legs.length;
  useEffect(() => {
    if (n === 0) disarm();
  }, [n]);
  return (
    <button
      class={`${cls}${armed ? ' armed' : ''}`}
      data-testid={testId}
      disabled={n === 0 || tradeMode.value !== 'paper'}
      aria-live="polite"
      title={armed ? 'Press again to exit everything at the market price' : 'Exit every leg at the market price (press twice). Sold legs are bought back first.'}
      onClick={() => {
        if (!armed) return arm();
        disarm();
        exitGroup(legs, 'all', t.ltp);
      }}
    >
      {armed ? (plain ? 'Tap again to exit' : `Tap again: exit all ${n} leg${n === 1 ? '' : 's'}`) : plain ? 'Exit all' : `Exit all ${n > 0 ? n : ''}`.trim()}
    </button>
  );
}

// ------------------------------------------------------------------------------------------------ the summary

function Summary({ legs, roomy }: { legs: readonly Leg[]; roomy: boolean }) {
  const s = summarize(legs);
  const cap = s.captured;
  const bar = cap === null ? 0 : Math.max(0, Math.min(1, cap));
  const p = s.payoff;
  return (
    <div class="cp-sum" data-testid="tm-summary">
      <div class="cp-pnl">
        <span class="k">Open P&amp;L</span>
        <b class={`num ${tone(s.openPnl)}`} data-testid="tm-pnl">
          {signed(s.openPnl)}
        </b>
        {!s.complete ? <span class="muted"> · some prices missing</span> : null}
      </div>
      <div class="cp-cap" title="How much of the premium you took in is already yours: open profit ÷ the net premium collected when the legs were opened.">
        {cap !== null ? (
          <>
            <div class="cp-bar" role="img" aria-label={`${Math.round(cap * 100)} percent of the credit captured`}>
              <i class={cap < 0 ? 'neg' : ''} style={`width:${Math.round(bar * 100)}%`} />
            </div>
            <span class="num">
              {Math.round(cap * 100)}% of ₹{inr(s.netCredit)} credit
            </span>
          </>
        ) : (
          <span class="muted num">Opened for a debit of ₹{inr(-s.netCredit)}</span>
        )}
      </div>
      {roomy ? (
        <div class="cp-facts">
          <span title="Paper margin: 12% of the strike × units of every sold leg, with no credit for hedges. Your broker’s real margin is lower for a hedged position.">
            <span class="k">Margin (paper)</span>
            <b class="num">{s.margin > 0 ? `₹${inr(s.margin)}` : '–'}</b>
          </span>
          <span title="Best result at expiry">
            <span class="k">Max profit</span>
            <b class="num up">{p ? (p.maxProfit === null ? 'Unlimited' : signed(p.maxProfit)) : '–'}</b>
          </span>
          <span title="Worst result at expiry">
            <span class="k">Max loss</span>
            <b class="num down">{p ? (p.maxLoss === null ? 'Unlimited' : signed(p.maxLoss)) : '–'}</b>
          </span>
          <span title={s.expiry ? `Prices where the result at ${expiryShort(s.expiry)} crosses zero` : 'The legs are in different expiries, so there is no single expiry picture'}>
            <span class="k">Break-evens</span>
            <b class="num">{p && p.breakevens.length ? p.breakevens.map((b) => inr(b)).join(' · ') : '–'}</b>
          </span>
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ one leg

function RollSheet({ leg, rect, onClose }: { leg: Leg; rect: DOMRect | null; onClose: () => void }) {
  const t = useTrader();
  const opts: RollOption[] = t.chain ? rollOptions(leg, t.rows, t.chain.expiry, t.ltp) : [];
  return (
    <Popover rect={rect} onClose={onClose} align="right">
      <div class="cp-pop cp-roll" data-testid={`tm-roll-sheet-${leg.sym}`}>
        <div class="menu-title">
          Roll {strikeLabel(leg.strike)} {leg.right} to…
        </div>
        {opts.length === 0 ? (
          <div class="tw-note" style="max-width:260px">
            {t.chain && leg.expiry !== t.chain.expiry ? `This leg is in the ${expiryShort(leg.expiry)} expiry. Show that expiry in the chain to roll it.` : 'There are no strikes to roll to in this chain.'}
          </div>
        ) : (
          opts.map((o) => (
            <button
              key={o.key}
              class="cp-opt"
              data-testid={`tm-roll-${o.strike}`}
              disabled={o.net === undefined}
              onClick={() => {
                onClose();
                rollLeg(leg, o, t.ltp);
              }}
            >
              <span>
                <b>{o.label}</b> <span class="muted num">{strikeLabel(o.strike)} {leg.right}</span>
              </span>
              <span class="num">
                {o.net === undefined ? <span class="muted">no price yet</span> : <b class={tone(o.net)}>{o.net >= 0 ? `+₹${inr(o.net)} credit` : `−₹${inr(-o.net)} debit`}</b>}
              </span>
            </button>
          ))
        )}
        <div class="tw-note" style="max-width:280px">
          Closes this leg and opens the same lots at the new strike, at the prices now (paper). Both happen together or not at all.
        </div>
      </div>
    </Popover>
  );
}

function LegRow({ leg, all }: { leg: Leg; all: readonly Leg[] }) {
  const t = useTrader();
  const roll = usePopover();
  const half = halfLots(leg);
  const ready = leg.lot > 0 && leg.ltp !== undefined;
  const what = leg.short ? 'sell' : 'buy';
  return (
    <div class="cp-leg" data-testid={`tm-pos-${leg.sym}`}>
      <div class="c-name">
        <b>
          {strikeLabel(leg.strike)} {leg.right}
        </b>
        <span class="muted"> {expiryShort(leg.expiry)}</span> <i class={`cp-side ${leg.short ? 'sold' : 'bought'}`}>{leg.short ? 'Sold' : 'Bought'}</i>
      </div>
      <div class={`c-lots num ${leg.short ? 'down' : 'up'}`} title={`${leg.lots || '?'} lot${leg.lots === 1 ? '' : 's'}, ${Math.abs(leg.qty)} units`}>
        {lotsOf(leg.qty, leg.lot || undefined)}
        <span class="muted"> lot{leg.lots === 1 ? '' : 's'}</span>
      </div>
      <div class="c-avg num" title="Average price you opened at">
        <span class="muted lbl">Avg </span>
        {inr2(leg.avg)}
      </div>
      <div class="c-ltp num" title="Price now">
        <span class="muted lbl">LTP </span>
        {leg.ltp !== undefined ? inr2(leg.ltp) : '·'}
      </div>
      <div class={`c-pnl num ${tone(leg.pnl)}`}>{signed(leg.pnl)}</div>
      <div class="c-act">
        <button class="cp-btn" data-testid={`tm-half-${leg.sym}`} disabled={!ready || half < 1} title={half < 1 ? 'Only one lot — use Exit' : `Exit ${half} of ${leg.lots} lots at the market price`} onClick={() => exitHalf(all, leg, t.ltp)}>
          Exit ½
        </button>
        <button class="cp-btn" data-testid={`tm-close-${leg.sym}`} disabled={!ready} title={`Exit all ${leg.lots} lot${leg.lots === 1 ? '' : 's'} at the market price (paper)`} onClick={() => exitLeg(all, leg, t.ltp)}>
          Exit
        </button>
        <button class="cp-btn" data-testid={`tm-add-${leg.sym}`} disabled={!ready} title={`Add one lot: ${what} one more lot of this contract at the market price (paper)`} onClick={() => addLot(leg, t.ltp)}>
          +1 lot
        </button>
        <button class="cp-btn" data-testid={`tm-roll-${leg.sym}`} disabled={!ready} aria-haspopup="dialog" title="Close this leg and open the same lots at another strike" onClick={roll.toggle}>
          Roll
        </button>
      </div>
      <RollSheet leg={leg} rect={roll.rect} onClose={roll.close} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ the Exit menu

function ExitMenu({ legs }: { legs: readonly Leg[] }) {
  const t = useTrader();
  const pop = usePopover();
  return (
    <>
      <button class="btn" data-testid="tm-exit-menu" disabled={legs.length === 0} aria-haspopup="menu" onClick={pop.toggle} title="Exit a group of legs at the market price">
        Exit <ChevronDown size={14} />
      </button>
      <Popover rect={pop.rect} onClose={pop.close} align="left">
        <div class="cp-pop" data-testid="tm-exit-menu-body">
          <div class="menu-title">Exit which legs? (market price, paper)</div>
          {SCOPES.filter((s) => s.id !== 'all').map((s) => {
            const info = groupInfo(legs, s.id as Scope);
            const n = info.legs.length;
            return (
              <button
                key={s.id}
                class="cp-opt col"
                data-testid={`tm-exit-${s.id}`}
                disabled={n === 0}
                title={s.hint}
                onClick={() => {
                  pop.close();
                  exitGroup(legs, s.id, t.ltp);
                }}
              >
                <span class="row">
                  <span>
                    <b>{s.label}</b> <span class="muted">{n === 0 ? 'none' : n === 1 ? '1 leg' : `${n} legs`}</span>
                  </span>
                  {n > 0 ? <span class={`num ${tone(info.pnl)}`}>{signed(info.pnl)}</span> : null}
                </span>
                {info.gaps.length > 0 ? (
                  <span class="cp-warn" data-testid={`tm-exit-${s.id}-warn`}>
                    ⚠ Leaves {info.gaps.map((g) => `${strikeLabel(g.strike)} ${g.right}`).join(', ')} sold without cover
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ risk rules

function RulesTab({ legs }: { legs: readonly Leg[] }) {
  const t = useTrader();
  const rule = ruleOf(t.under);
  const [target, setTarget] = useState(rule.target !== null ? String(rule.target) : '');
  const [stop, setStop] = useState(rule.stop !== null ? String(rule.stop) : '');
  const tgt = parseAmount(target);
  const stp = parseAmount(stop);
  const bad = tgt === undefined || stp === undefined;
  const none = tgt === null && stp === null;
  const s = summarize(legs);
  useEffect(() => {
    setTarget(rule.target !== null ? String(rule.target) : '');
    setStop(rule.stop !== null ? String(rule.stop) : '');
  }, [t.under]);
  const apply = (on: boolean): void => {
    if (bad) return;
    const next: Rule = { on: on && !none, target: tgt ?? null, stop: stp ?? null };
    setRule(t.under, next);
    if (on && none) toast('Enter an amount first', 'Set a target, a stop-loss, or both.', 'warn');
  };
  return (
    <div class="cp-rules" data-testid="tm-rules">
      <div class="tw-note">
        Exit every {t.under} leg by itself when the open profit or loss reaches an amount you set. <b>It only runs while this page is open in this browser</b> (paper positions) — it is not a stop-loss order at a broker, and closing the tab stops it.
      </div>
      <label class="cp-field">
        <span>Exit everything when profit reaches (₹)</span>
        <input class="tw-lotsin wide" data-testid="rule-target" inputMode="decimal" placeholder="no target" value={target} aria-invalid={tgt === undefined} onInput={(e) => setTarget((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <label class="cp-field">
        <span>Exit everything when loss reaches (₹)</span>
        <input class="tw-lotsin wide" data-testid="rule-stop" inputMode="decimal" placeholder="no stop-loss" value={stop} aria-invalid={stp === undefined} onInput={(e) => setStop((e.currentTarget as HTMLInputElement).value)} />
      </label>
      {bad ? (
        <div class="cp-warn" role="alert" data-testid="rule-error">
          Enter a plain amount above zero, like 5000.
        </div>
      ) : null}
      <div class="cp-rule-row">
        {rule.on ? (
          <button class="btn" data-testid="rule-off" onClick={() => setRule(t.under, { ...rule, on: false })}>
            Stop watching
          </button>
        ) : (
          <button class="btn primary" data-testid="rule-on" disabled={bad || none} onClick={() => apply(true)}>
            Start watching
          </button>
        )}
        {rule.on || (!bad && !none && (rule.target !== tgt || rule.stop !== stp)) ? (
          <button class="btn" data-testid="rule-save" disabled={bad || none} onClick={() => apply(rule.on)}>
            Save amounts
          </button>
        ) : null}
        <span class="muted num" data-testid="rule-status">
          {rule.on
            ? `Watching · open P&L ${legs.length ? signed(s.openPnl) : '–'}${rule.target !== null ? ` · target +₹${inr(rule.target)}` : ''}${rule.stop !== null ? ` · stop −₹${inr(rule.stop)}` : ''}`
            : 'Not watching'}
        </span>
      </div>
      {tradeMode.value !== 'paper' ? <div class="tw-note">Live mode: rules do not place real orders. They only run on paper positions.</div> : null}
    </div>
  );
}

/** Watches the open profit while the page is open and, when a rule is reached, exits everything in that underlying (see rules.ts for the limits). Draws nothing. */
export function RulesRunner() {
  const t = useTrader();
  void paperTick.value;
  const rule = ruleOf(t.under);
  const legs = legsOf(paperBook.state.positions, t.under, t.ltp);
  const s = summarize(legs);
  const hit = tradeMode.value === 'paper' && legs.length > 0 && s.complete ? ruleHit(rule, s.openPnl) : null;
  const busy = useRef(false);
  useEffect(() => {
    if (!hit || busy.current) return;
    busy.current = true;
    setRule(t.under, { ...rule, on: false }); // off first: the rule fires once, never twice
    const ok = exitPicks(legs, legs.map((leg) => ({ leg, lots: leg.lots })), t.ltp, `${t.under}: ${legs.length} leg${legs.length === 1 ? '' : 's'}, open P&L ${signed(s.openPnl)}`, hit === 'target' ? 'Target reached: exited everything' : 'Stop-loss reached: exited everything');
    if (!ok) toast('Rule switched off', `The ${hit === 'target' ? 'target' : 'stop-loss'} was reached but the legs could not be exited. Close them yourself.`, 'warn', 12000);
    busy.current = false;
  }, [hit]);
  return null;
}

// ------------------------------------------------------------------------------------------------ the panel

export function PositionsWidget() {
  return tradeMode.value === 'live' ? <LivePositions /> : <PaperCockpit />;
}

function PaperCockpit() {
  const t = useTrader();
  void paperTick.value;
  const [tab, setTab] = useState<'legs' | 'rules'>('legs');
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const legs = legsOf(paperBook.state.positions, t.under, t.ltp);
  const rule = ruleOf(t.under);
  const narrow = w > 0 && w < 560;
  const roomy = h === 0 || h >= 250;
  const last = undoable();
  void lastAction.value;
  const phone = isPhone(); // on a phone the bottom bar already has Exit all
  const foot =
    tab === 'legs' && legs.length > 0 ? (
      <div class="cp-foot">
        <ExitMenu legs={legs} />
        {phone ? null : <ExitAllButton legs={legs} testId="tm-close-all" />}
        {last ? (
          <button class="btn cp-undo" data-testid="tm-undo" title="Put the paper book back exactly as it was before this" onClick={() => undoLast()}>
            Undo · {last.label}
          </button>
        ) : null}
        {rule.on ? (
          <button class="cp-chip" data-testid="tm-rule-chip" title="A risk rule is watching this position" onClick={() => setTab('rules')}>
            Rules on
          </button>
        ) : null}
      </div>
    ) : null;
  return (
    <div class={`cp${narrow ? ' narrow' : ''}`} ref={ref} data-testid="tm-cockpit">
      <div class="cp-tabs" role="tablist" aria-label="Positions">
        <button role="tab" aria-selected={tab === 'legs'} class={tab === 'legs' ? 'on' : ''} data-testid="tm-cp-legs" onClick={() => setTab('legs')}>
          Positions{legs.length ? ` (${legs.length})` : ''}
        </button>
        <button role="tab" aria-selected={tab === 'rules'} class={tab === 'rules' ? 'on' : ''} data-testid="tm-cp-rules" onClick={() => setTab('rules')}>
          Risk rules{rule.on ? ' ●' : ''}
        </button>
        {narrow ? null : foot}
      </div>
      {tab === 'rules' ? (
        <RulesTab legs={legs} />
      ) : legs.length === 0 ? (
        <div class="tw-empty" data-testid="tm-no-positions">
          No open {t.under} option positions (paper). Pick a price in the chain and press Sell or Buy, or use Quick trade.
        </div>
      ) : (
        <>
          <Summary legs={legs} roomy={roomy} />
          <div class="cp-legs tw-scroll" data-testid="tm-positions">
            {narrow ? null : (
              <div class="cp-leg cp-head" aria-hidden="true">
                <div class="c-name">Contract</div>
                <div class="c-lots">Lots</div>
                <div class="c-avg">Avg</div>
                <div class="c-ltp">LTP</div>
                <div class="c-pnl">P&amp;L</div>
                <div class="c-act" />
              </div>
            )}
            {legs.map((l) => (
              <LegRow key={l.sym} leg={l} all={legs} />
            ))}
          </div>
          {narrow ? foot : null}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ Live: read only

function LivePositions() {
  const t = useTrader();
  const live = livePositions.value;
  const under = t.under;
  const mine = (live ?? []).filter((p) => p.ticker.toUpperCase().startsWith(under));
  return (
    <div class="tw-pos">
      <div class="tw-note">Live mode · positions at your broker (read only here). Nothing on this screen sends an exit: close them from the Trade tab, one contract at a time.</div>
      {live === null ? <div class="tw-empty">Open the Trade tab once to load your broker positions.</div> : null}
      {live && mine.length === 0 ? <div class="tw-empty">No open {under} positions at your broker.</div> : null}
      {mine.length > 0 ? (
        <table class="tw-table" data-testid="tm-live-positions">
          <thead>
            <tr>
              <th>Contract</th>
              <th>Qty</th>
              <th>Avg</th>
              <th>LTP</th>
              <th>P&amp;L</th>
            </tr>
          </thead>
          <tbody>
            {mine.map((p) => (
              <tr key={p.ticker}>
                <td>{p.ticker}</td>
                <td class="num">{p.qty}</td>
                <td class="num">{inr2(p.avgPrice)}</td>
                <td class="num">{p.ltp !== undefined ? inr2(p.ltp) : '–'}</td>
                <td class={`num ${tone(p.pnl)}`}>{signed(p.pnl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
