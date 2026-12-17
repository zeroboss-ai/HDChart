// Alert creation and About (data sources, limits, credits). The Indian-feed screen lives in ConnectDialog.tsx.

import { useEffect, useMemo, useState } from 'preact/hooks';
import { BUILTIN_INDICATORS, computeIndicator, defaultInputs, getBuiltin, toCandleArrays } from '../indicators/registry';
import type { IndicatorDef } from '../indicators/types';
import type { AlertCondition } from '../engine/alerts';
import { activePanel } from '../state/workspace';
import { askNotificationPermission, engine } from './alertsRuntime';
import { alertDraft, data, dialog, toast, useProviderStatus } from './store';
import { Dialog, FeedBadge } from './ui';
import { BRAND } from '../brand';
import type { SessionInfo } from '@shared/protocol';

// ------------------------------------------------------------------ alerts

const plotCache = new Map<string, { id: string; title: string }[]>();
function plotsOf(def: IndicatorDef): { id: string; title: string }[] {
  const hit = plotCache.get(def.id);
  if (hit) return hit;
  const candles = Array.from({ length: 120 }, (_, i) => {
    const c = 100 + Math.sin(i / 6) * 8 + i * 0.05;
    return { t: 1_700_000_000 + i * 900, o: c - 0.4, h: c + 1, l: c - 1, c: c + 0.3, v: 1000 + (i % 7) * 100 };
  });
  let out: { id: string; title: string }[] = [];
  try {
    out = computeIndicator(def, toCandleArrays(candles, 900, 'UTC'), defaultInputs(def)).plots.filter((p) => !p.hidden).map((p) => ({ id: p.id, title: p.title }));
  } catch {
    out = [];
  }
  plotCache.set(def.id, out);
  return out;
}

export function AlertDialog() {
  const draft = alertDraft.value;
  const panel = activePanel.value;
  const symbolId = draft?.symbolId ?? panel.symbolId;
  const [kind, setKind] = useState<'price' | 'indicator'>('price');
  const [level, setLevel] = useState(draft?.level !== undefined ? String(Number(draft.level.toFixed(4))) : '');
  const [dir, setDir] = useState<'any' | 'up' | 'down'>('any');
  const [trigger, setTrigger] = useState<'once' | 'every_time'>('once');
  const [note, setNote] = useState('');
  const [sound, setSound] = useState(true);
  const [defId, setDefId] = useState(panel.indicators.find((i) => getBuiltin(i.defId))?.defId ?? 'rsi');
  const def = getBuiltin(defId) ?? BUILTIN_INDICATORS[0];
  const plots = useMemo(() => plotsOf(def), [def]);
  const [plotId, setPlotId] = useState(plots[0]?.id ?? '');
  const [op, setOp] = useState<'cross_above' | 'cross_below' | 'above' | 'below'>('cross_above');
  const [indLevel, setIndLevel] = useState('70');
  useEffect(() => setPlotId(plots[0]?.id ?? ''), [plots]);

  const lv = Number(level);
  const ilv = Number(indLevel);
  const valid = kind === 'price' ? Number.isFinite(lv) && level.trim() !== '' && lv > 0 : Number.isFinite(ilv) && indLevel.trim() !== '' && !!plotId;

  const create = () => {
    if (!valid) return;
    const cond: AlertCondition = kind === 'price' ? { type: 'price', level: lv, dir } : { type: 'indicator', defId: def.id, inputs: panel.indicators.find((i) => i.defId === def.id)?.inputs ?? defaultInputs(def), plotId, op, level: ilv };
    engine.add({ symbolId, interval: kind === 'indicator' ? panel.interval : undefined, cond, trigger, sound, note: note.trim() || undefined });
    void askNotificationPermission();
    toast('Alert created', 'It runs only while this browser tab is open.');
    dialog.value = null;
  };

  return (
    <Dialog title={`New alert — ${symbolId.split(':')[1] ?? symbolId}`} onClose={() => (dialog.value = null)}>
      <div class="dialog-body" style="display:flex;flex-direction:column;gap:14px">
        <div class="seg" style="align-self:flex-start">
          <button class={kind === 'price' ? 'on' : ''} onClick={() => setKind('price')}>
            Price
          </button>
          <button class={kind === 'indicator' ? 'on' : ''} onClick={() => setKind('indicator')}>
            Indicator
          </button>
        </div>
        {kind === 'price' ? (
          <div class="form-grid">
            <div class="field">
              <label>Price level</label>
              <input class="input num" type="number" step="any" value={level} onInput={(e) => setLevel((e.currentTarget as HTMLInputElement).value)} autoFocus />
            </div>
            <div class="field">
              <label>Direction</label>
              <select class="select" value={dir} onChange={(e) => setDir((e.currentTarget as HTMLSelectElement).value as typeof dir)}>
                <option value="any">Crosses (either way)</option>
                <option value="up">Crosses above</option>
                <option value="down">Crosses below</option>
              </select>
            </div>
          </div>
        ) : (
          <div class="form-grid">
            <div class="field">
              <label>Indicator ({panel.interval}, evaluated on bar close)</label>
              <select class="select" value={defId} onChange={(e) => setDefId((e.currentTarget as HTMLSelectElement).value)}>
                {BUILTIN_INDICATORS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div class="field">
              <label>Plot</label>
              <select class="select" value={plotId} onChange={(e) => setPlotId((e.currentTarget as HTMLSelectElement).value)}>
                {plots.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
            <div class="field">
              <label>Condition</label>
              <select class="select" value={op} onChange={(e) => setOp((e.currentTarget as HTMLSelectElement).value as typeof op)}>
                <option value="cross_above">Crosses above</option>
                <option value="cross_below">Crosses below</option>
                <option value="above">Is above</option>
                <option value="below">Is below</option>
              </select>
            </div>
            <div class="field">
              <label>Value</label>
              <input class="input num" type="number" step="any" value={indLevel} onInput={(e) => setIndLevel((e.currentTarget as HTMLInputElement).value)} />
            </div>
          </div>
        )}
        <div class="form-grid">
          <div class="field">
            <label>Trigger</label>
            <select class="select" value={trigger} onChange={(e) => setTrigger((e.currentTarget as HTMLSelectElement).value as typeof trigger)}>
              <option value="once">Only once</option>
              <option value="every_time">Every time (30 s cool-down)</option>
            </select>
          </div>
          <div class="field">
            <label>Note (optional)</label>
            <input class="input" value={note} maxLength={80} onInput={(e) => setNote((e.currentTarget as HTMLInputElement).value)} />
          </div>
        </div>
        <label class="check">
          <input type="checkbox" checked={sound} onChange={(e) => setSound((e.currentTarget as HTMLInputElement).checked)} /> Play a sound
        </label>
        <div class="note-box" style="margin:0">
          Alerts are evaluated by this browser tab while it is open. Closing the tab, or a sleeping computer, means no alert.
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button class="btn" onClick={() => (dialog.value = null)}>
            Cancel
          </button>
          <button class="btn primary" disabled={!valid} onClick={create}>
            Create alert
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ about

export function AboutDialog() {
  return (
    <Dialog title={`About ${BRAND.name}`} onClose={() => (dialog.value = null)}>
      <div class="dialog-body about">
        <h3>Where prices come from</h3>
        <ul>
          <li>
            <b>Crypto</b> — Binance public market data (exact exchange candles + live stream). Unavailable in a few countries; the app then says so instead of showing stale prices.
          </li>
          <li>
            <b>Indian markets</b> — live through your own broker login on the feed hub; live bars are built from ticks and re-checked against the broker's candle history after each bar closes. With no broker connected the hub offers a <b>free delayed feed</b> (NSE/BSE about 15 minutes behind) from Yahoo Finance's unofficial web service: not live, not exchange-licensed, may change or stop without notice, for personal use. It is always labelled DELAYED, with the measured age of the price.</li>
          <li>
            <b>Forex</b> — also from that free delayed feed (Yahoo Finance, unofficial), whichever broker is connected. Prices run a little behind and forex has no volume figures, so volume-based tools are not meaningful there. Without the hub, Indian and forex symbols show as locked.
          </li>
          <li>
            <b>US and world markets</b> — indices, stocks and ETFs of the US, Canada, Brazil, London, Frankfurt, Paris, Amsterdam, Zurich, Madrid, Milan, Stockholm, Tokyo, Hong Kong, Shanghai, Shenzhen, Seoul, Taiwan, Singapore and Australia, from the same free delayed feed (Yahoo Finance, unofficial) — no login, whichever broker is connected. Each symbol trades in its own exchange's hours and time zone, and daily bars follow that exchange's calendar day. The built-in list is a convenience written from memory: if a ticker has no data it says so, and you can type any ticker yourself (<b>US:AMD</b>, <b>LSE:SHEL</b>, <b>TSE:7203</b>, <b>VOD.L</b>). Exchange holidays, lunch breaks (Tokyo, Hong Kong, China) and pre/post-market trading are not modelled.
          </li>
          <li>
            <b>Demo</b> — synthetic data, always labelled <b>SIMULATED</b>. Never real prices.
          </li>
        </ul>
        <h3>Things to know</h3>
        <ul>
          <li>Every chart shows its feed state (LIVE / DELAYED / STALE / CLOSED / OFFLINE / SIMULATED). If it isn't LIVE, don't trade off it.</li>
          <li>Alerts are evaluated by this browser tab while it is open — there is no server-side alerting.</li>
          <li>Footprint and the depth heatmap are built from live data received <b>while the chart is open</b> — they start empty and there is no history to scroll back to. Bars that began before that are outlined with a dashed border.</li>
          <li>Footprint on Indian symbols is an <b>estimate</b> (tick rule on quote updates), not real trade-by-trade data. Crypto footprint uses real trades.</li>
          <li>The volume profile is calculated from the candles on screen (each candle's volume spread over its range), so it is an approximation of volume-at-price.</li>
          <li>AI-built indicators are scripts written by an AI model and run in a locked sandbox (no internet, 2-second limit). They are only as correct as the AI&rsquo;s idea of the indicator — check them against a chart you trust. The AI key is yours, stored in this browser only.</li>
          <li>NSE/BSE holidays are not modelled; the market-closed state follows weekday hours only.</li>
          <li>Educational tool, not investment advice.</li>
        </ul>
        <h3>Credits</h3>
        <p>
          Charts are drawn by{' '}
          <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener noreferrer">
            TradingView Lightweight Charts™
          </a>
          , used under the Apache-2.0 licence. Copyright © 2025 TradingView, Inc.{' '}
          <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
            https://www.tradingview.com/
          </a>
          . HD Chart is not made by, or connected to, TradingView. Interface: Preact, Lucide icons, Inter &amp; JetBrains Mono. Full notice:{' '}
          <a href="/THIRD-PARTY-NOTICES.txt" target="_blank" rel="noopener noreferrer">
            THIRD-PARTY-NOTICES.txt
          </a>
          .
        </p>
      </div>
    </Dialog>
  );
}
