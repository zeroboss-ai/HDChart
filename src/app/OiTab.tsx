// The Open interest tab: PCR, max pain, support / resistance and the strike-wise OI chart for one underlying, always one tap away —
// a tab in the side panel on a computer, a button in the bottom bar on a phone. It is the same data as the option chain's "OI chart" view
// (one hub call, refreshed about every 45 s while it is on screen), in a layout made for a narrow column. The full chain (prices, orders) is one button away.

import { useEffect, useRef, useState } from 'preact/hooks';
import { ChevronDown, ChevronLeft, ExternalLink } from 'lucide-preact';
import type { FnoChain } from '../../shared/protocol';
import { formatPrice } from '../chart/format';
import { expiryShort, underlyingOf } from '../data/fno';
import { maxPain as maxPainOf } from '../data/oi';
import { workspace } from '../state/workspace';
import { Trouble, Underlyings, problemOf, useOiFeed, useOiUnit, type Problem } from './fnoShared';
import { OiChart, OiChartControls, OiSummary, clockLabel, type OiMode } from './OiPanels';
import { brokerEpoch, data, openChain, useSymbol } from './store';

const KEY = 'hdc.oi.under';
const DEFAULT_UNDER = 'NIFTY';
const load = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const save = (u: string): void => {
  try {
    localStorage.setItem(KEY, u);
  } catch {
    /* private window: the choice lasts until the tab closes */
  }
};

interface Px {
  ltp: number;
  pc?: number;
}

export function OiTab() {
  const client = data.india.client;
  const ws = workspace.value;
  const panel = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  const sym = useSymbol(panel?.symbolId);
  const fromChart = underlyingOf(sym); // the chart you are looking at decides the first underlying (RELIANCE chart → RELIANCE OI)

  const [under, setUnder] = useState<string>(() => fromChart ?? load() ?? DEFAULT_UNDER);
  const [picking, setPicking] = useState(false);
  const manual = useRef(false);
  const [expiry, setExpiry] = useState<string | undefined>(undefined);
  const [chain, setChain] = useState<FnoChain | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [spot, setSpot] = useState<Px | undefined>(undefined);
  const [fut, setFut] = useState<Px | undefined>(undefined);
  const [unit, setUnit] = useOiUnit();
  const [mode, setMode] = useState<OiMode>('oi');
  const [drawn, setDrawn] = useState(20);
  const epoch = brokerEpoch.value; // a broker signing in or out: look again (this tab stays open, unlike the option chain dialog)

  // follow the chart's underlying until the user picks one by hand
  useEffect(() => {
    if (manual.current || !fromChart || fromChart === under) return;
    setUnder(fromChart);
    setExpiry(undefined);
  }, [fromChart]);

  const choose = (name: string): void => {
    manual.current = true;
    save(name);
    setPicking(false);
    if (name !== under) {
      setUnder(name);
      setExpiry(undefined);
    }
  };

  // ---- the chain: the expiries, the lot size and the id of the price to follow
  useEffect(() => {
    let live = true;
    setChain(null);
    setProblem(null);
    setSpot(undefined);
    setFut(undefined);
    client.fnoChain(under, expiry).then(
      (c) => live && setChain(c),
      (e) => live && setProblem(problemOf(e)),
    );
    return () => {
      live = false;
    };
  }, [under, expiry, attempt, epoch]);

  // ---- the underlying's price (and the future's): one quick request, then ticks
  const centreId = chain ? (chain.spot ?? chain.fut?.id) : undefined;
  const futId = chain?.fut?.id;
  const spotRef = useRef<number | undefined>(undefined);
  spotRef.current = chain?.spot ? spot?.ltp : (fut?.ltp ?? spot?.ltp);
  useEffect(() => {
    if (!centreId) return;
    let live = true;
    let wait: ReturnType<typeof setTimeout> | null = null;
    let latest: Px | undefined;
    const show = (p: Px): void => {
      latest = p;
      if (wait) return;
      wait = setTimeout(() => {
        wait = null;
        if (live && latest) setSpot(latest);
      }, 250);
    };
    client.json<{ ltp: number }>(`/api/in/quote?sym=${encodeURIComponent(centreId)}`).then(
      (r) => live && Number.isFinite(r.ltp) && r.ltp > 0 && setSpot((cur) => cur ?? { ltp: r.ltp }),
      () => undefined,
    );
    const off = client.subscribeTicks(centreId, (t) => show({ ltp: t.ltp, pc: t.pc }));
    return () => {
      live = false;
      if (wait) clearTimeout(wait);
      off();
    };
  }, [centreId]);
  useEffect(() => {
    if (!futId) return;
    let live = true;
    const off = client.subscribeTicks(futId, (t) => live && setFut({ ltp: t.ltp, pc: t.pc }));
    return () => {
      live = false;
      off();
    };
  }, [futId]);

  const { oi, problem: oiProblem, retry: oiRetry } = useOiFeed(chain, () => spotRef.current, (chain?.spot ? spot?.ltp : (fut?.ltp ?? spot?.ltp)) !== undefined);

  const lot = chain?.fut?.lot ?? chain?.rows.find((r) => r.ce)?.ce?.lot;
  const price = chain?.spot ? spot?.ltp : (spot?.ltp ?? fut?.ltp);

  if (picking) {
    return (
      <div class="oi-tab" data-testid="oi-tab">
        <div class="oi-head">
          <button class="ibtn" aria-label="Back" title="Back" onClick={() => setPicking(false)}>
            <ChevronLeft size={18} />
          </button>
          <span class="nm">Pick an underlying</span>
        </div>
        <Underlyings onPick={choose} />
      </div>
    );
  }

  return (
    <div class="oi-tab" data-testid="oi-tab">
      <div class="oi-head">
        <button class="oi-under" data-testid="oi-under" aria-label={`Underlying: ${under}. Change`} title="Change underlying" onClick={() => setPicking(true)}>
          <span class="nm">{under}</span>
          <ChevronDown size={15} />
        </button>
        {price !== undefined ? (
          <span class="num" data-testid="oi-spot" title="Price of the underlying">
            {formatPrice(price, 2)}
          </span>
        ) : null}
        <span style="flex:1" />
        <button class="btn" data-testid="oi-open-chain" title="Open the full option chain with prices" onClick={() => openChain(under, ws.active)}>
          <ExternalLink size={14} /> Chain
        </button>
      </div>

      {chain ? (
        <div class="oc-exp" role="tablist" aria-label="Expiry">
          {chain.expiries.map((e) => (
            <button key={e} role="tab" aria-selected={e === chain.expiry} class={e === chain.expiry ? 'on' : ''} data-testid={`oi-exp-${e}`} onClick={() => e !== chain.expiry && setExpiry(e)}>
              {expiryShort(e)}
            </button>
          ))}
        </div>
      ) : null}

      {problem ? (
        <Trouble p={problem} retry={() => setAttempt((n) => n + 1)} />
      ) : !chain ? (
        <div class="empty">
          <span class="spinner" />
        </div>
      ) : (
        <>
          <div class="oc-view">
            <div class="seg" role="group" aria-label="Open interest unit">
              <button class={unit === 'qty' ? 'on' : ''} aria-pressed={unit === 'qty'} data-testid="oi-unit-qty" onClick={() => setUnit('qty')} title="Open interest in shares (lots × lot size)">
                Qty
              </button>
              <button class={unit === 'lots' ? 'on' : ''} aria-pressed={unit === 'lots'} data-testid="oi-unit-lots" onClick={() => setUnit('lots')} title={lot ? `Open interest in lots (1 lot = ${lot})` : 'Open interest in lots'}>
                Lots
              </button>
            </div>
            <span class="grow" />
            {oi ? (
              <span class="upd" data-testid="oi-updated" title="Open interest is a snapshot from your broker; it refreshes about every 45 seconds">
                OI as of {clockLabel(oi.at)}
              </span>
            ) : !oiProblem ? (
              <span class="upd" data-testid="oi-loading">
                <span class="spinner" style="width:11px;height:11px;vertical-align:-1px" /> loading…
              </span>
            ) : null}
          </div>
          {oi ? (
            <>
              <OiSummary oi={oi} unit={unit} lot={lot} futLtp={fut?.ltp} futPc={fut?.pc} />
              <OiChartControls mode={mode} setMode={setMode} hasPrev={oi.hasPrev} strikes={drawn} setStrikes={setDrawn} available={oi.rows.length} />
              <OiChart compact oi={oi} rows={oi.rows} mode={oi.hasPrev ? mode : 'oi'} unit={unit} lot={lot} spot={price} pain={maxPainOf(oi.rows)} maxStrikes={drawn} />
              <div class="oc-oi-note">
                Red = calls, green = puts. {oi.hasPrev ? '' : 'No change view: your broker does not send the previous close’s OI. '}
                PCR, max pain and totals use the {oi.rows.length} strikes the broker answered for{oi.partial ? ' (nearest the money — its request limits)' : ''}. A snapshot from your broker, not a stream.
              </div>
            </>
          ) : oiProblem ? (
            <div class="oc-oi-note" data-testid="oi-problem" data-code={oiProblem.code}>
              Open interest: {oiProblem.message}{' '}
              {oiProblem.code !== 'oi_unavailable' && oiProblem.code !== 'fno_unavailable' ? (
                <button class="btn" style="height:22px;padding:0 8px" onClick={oiRetry}>
                  Try again
                </button>
              ) : null}
            </div>
          ) : (
            <div class="empty">
              <span class="spinner" />
            </div>
          )}
        </>
      )}
    </div>
  );
}
