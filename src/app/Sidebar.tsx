// Right sidebar: watchlist (live prices), alerts, settings.

import { useEffect } from 'preact/hooks';
import { display, setDisplay, TEXT_SIZES, type Contrast, type NumberFont } from '../state/display';
import { Activity, BarChart3, BellOff, Download, Eye, Layers, Pause, Play, Plus, Trash2, X, Info, Moon, Sun, Settings, List } from 'lucide-preact';
import { getBuiltin } from '../indicators/registry';
import type { Alert } from '../engine/alerts';
import { defaultWorkspace, mutate, patchWorkspace, updatePanel, workspace, type SyncState } from '../state/workspace';
import { alertList, engine, firedLog } from './alertsRuntime';
import { OiTab } from './OiTab';
import { canInstall, isIosSafari, isStandalone, promptInstall } from './pwa';
import { alertDraft, data, dialog, page, setPage, sideTab, type SideTab, useProviderStatus } from './store';
import { isPhone } from './phone';
import { FeedBadge } from './ui';
import { COLOR_SCHEMES, GRID_MODES, HEX_RE, schemeOf, type Appearance } from '../state/appearance';
import { Watchlist } from './Watchlist';
import { OptionChainTab } from './OptionChain';
import { SidebarPositions } from './LivePositions';
import { istTodayKey, refreshTradeStatus, setDailyTradeMode, tradeMode, tradeStatus } from './trade';

// ------------------------------------------------------------------ alerts

function describe(a: Alert): string {
  const t = a.symbolId.split(':')[1] ?? a.symbolId;
  const c = a.cond;
  if (c.type === 'price') return `${t} ${c.dir === 'any' ? 'crosses' : c.dir === 'up' ? 'crosses above' : 'crosses below'} ${c.level}`;
  if (c.type === 'line') return `${t} crosses a trendline`;
  const def = getBuiltin(c.defId);
  return `${t} ${a.interval ?? ''}: ${def?.shortName ?? c.defId} ${c.op.replace('_', ' ')} ${c.level}`;
}

function AlertsPanel() {
  const list = alertList.value;
  const fired = firedLog.value;
  const ws = workspace.value;
  const active = ws.panels.find((p) => p.id === ws.active) ?? ws.panels[0];
  return (
    <div>
      <div class="note-box">
        <Info size={14} />
        <span>
          Alerts are checked <b>by this browser tab</b>. If you close the tab or your computer sleeps, they do not fire.
        </span>
      </div>
      <div style="display:flex;align-items:center;padding:4px 12px 8px;gap:8px">
        <span class="menu-title" style="padding:0;flex:1">
          Alerts ({list.length})
        </span>
        <button
          class="btn primary"
          style="height:28px"
          onClick={() => {
            alertDraft.value = { symbolId: active.symbolId };
            dialog.value = 'alert';
          }}
        >
          <Plus size={14} /> New
        </button>
      </div>
      {list.length === 0 ? <div class="empty">No alerts yet. Create one here or right-click… use the 🔔 button on a chart.</div> : null}
      {list.map((a) => (
        <div key={a.id} class="alert-row">
          <div style="flex:1;min-width:0">
            <div class="t">{describe(a)}</div>
            <div class="d muted" style="font-size:calc(12px * var(--ts, 1))">
              {a.status === 'triggered' ? 'Triggered' : a.status === 'paused' ? 'Paused' : 'Active'} · {a.trigger === 'once' ? 'once' : 'every time'}
              {a.triggerCount ? ` · fired ${a.triggerCount}×` : ''}
              {a.note ? ` · ${a.note}` : ''}
            </div>
          </div>
          <button class="ibtn" aria-label={a.status === 'active' ? 'Pause' : 'Activate'} title={a.status === 'active' ? 'Pause' : 'Activate'} onClick={() => engine.setStatus(a.id, a.status === 'active' ? 'paused' : 'active')}>
            {a.status === 'active' ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <button class="ibtn" aria-label="Delete alert" onClick={() => engine.remove(a.id)}>
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      {fired.length > 0 ? (
        <>
          <div class="menu-title" style="padding:14px 12px 4px">
            Recently fired
          </div>
          {fired.slice(0, 10).map((f, i) => (
            <div key={i} class="alert-row" style="opacity:.85">
              <BellOff size={14} />
              <div style="flex:1;min-width:0">
                <div class="t" style="font-size:calc(13px * var(--ts, 1))">
                  {f.alert.symbolId.split(':')[1]} · {f.detail}
                </div>
                <div class="muted" style="font-size:calc(12px * var(--ts, 1))">
                  {new Date(f.at).toLocaleTimeString()} @ {f.price}
                </div>
              </div>
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ settings

const TZS: [string, string][] = [
  ['local', 'Browser time zone'],
  ['Asia/Kolkata', 'India (IST)'],
  ['UTC', 'UTC'],
  ['Asia/Dubai', 'Dubai'],
  ['Asia/Singapore', 'Singapore'],
  ['Europe/London', 'London'],
  ['America/New_York', 'New York'],
];

/** candle colours (presets or your own) and grid lines — applied to every chart at once */
function AppearanceFields() {
  const a = workspace.value.appearance;
  const set = (patch: Partial<Appearance>): void => patchWorkspace({ appearance: { ...a, ...patch } });
  const cur = schemeOf(a);
  const shown = { up: a.up ?? themeColor('--up'), down: a.down ?? themeColor('--down') };
  return (
    <div class="field" data-testid="appearance">
      <label>Chart colours</label>
      <div class="scheme-row" role="group" aria-label="Colour presets">
        {COLOR_SCHEMES.map((s) => (
          <button key={s.id} class={`scheme${cur === s.id ? ' on' : ''}`} data-scheme={s.id} aria-pressed={cur === s.id} title={s.label} onClick={() => set({ up: s.up, down: s.down })}>
            <i style={{ background: s.up ?? themeColor('--up') }} />
            <i style={{ background: s.down ?? themeColor('--down') }} />
            <span>{s.label}</span>
          </button>
        ))}
      </div>
      <div class="color-pair">
        <label class="color-pick">
          <input type="color" aria-label="Rising candle colour" value={shown.up} onInput={(e) => set({ up: (e.currentTarget as HTMLInputElement).value.toLowerCase() })} />
          Rising
        </label>
        <label class="color-pick">
          <input type="color" aria-label="Falling candle colour" value={shown.down} onInput={(e) => set({ down: (e.currentTarget as HTMLInputElement).value.toLowerCase() })} />
          Falling
        </label>
        {cur === 'custom' ? <span class="muted" style="font-size:calc(12px * var(--ts, 1))">Custom</span> : null}
      </div>
      <label style="margin-top:6px">Grid lines</label>
      <div class="seg" role="group" aria-label="Grid lines">
        {GRID_MODES.map((g) => (
          <button key={g.id} class={a.grid === g.id ? 'on' : ''} data-grid={g.id} aria-pressed={a.grid === g.id} onClick={() => set({ grid: g.id })}>
            {g.label}
          </button>
        ))}
      </div>
      <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
        The colours also tint prices in the watchlist, so they always match the candles.
      </span>
    </div>
  );
}

/** the theme's own value of a colour variable as #rrggbb (colour inputs need that form) */
function themeColor(name: string): string {
  const root = document.documentElement;
  const inline = root.style.getPropertyValue(name);
  root.style.removeProperty(name); // read the theme's value, not an override
  const v = getComputedStyle(root).getPropertyValue(name).trim();
  if (inline) root.style.setProperty(name, inline);
  return HEX_RE.test(v) ? v : '#888888';
}

/** how the text looks on this device: size, number font, contrast (saved in this browser only) */
function DisplayFields() {
  const d = display.value;
  return (
    <div class="field" data-testid="display-settings">
      <label>Text size</label>
      <div class="seg" role="group" aria-label="Text size">
        {TEXT_SIZES.map((t) => (
          <button key={t.id} class={d.size === t.id ? 'on' : ''} data-size={t.id} aria-pressed={d.size === t.id} onClick={() => setDisplay({ size: t.id })}>
            {t.label}
          </button>
        ))}
      </div>
      <label style="margin-top:6px">Numbers</label>
      <div class="seg" role="group" aria-label="Number font">
        {(
          [
            ['clean', 'Clean'],
            ['mono', 'Monospace'],
          ] as [NumberFont, string][]
        ).map(([id, l]) => (
          <button key={id} class={d.num === id ? 'on' : ''} data-num={id} aria-pressed={d.num === id} onClick={() => setDisplay({ num: id })}>
            {l}
          </button>
        ))}
      </div>
      <label style="margin-top:6px">Text contrast</label>
      <div class="seg" role="group" aria-label="Text contrast">
        {(
          [
            ['normal', 'Normal'],
            ['high', 'High'],
          ] as [Contrast, string][]
        ).map(([id, l]) => (
          <button key={id} class={d.contrast === id ? 'on' : ''} data-contrast={id} aria-pressed={d.contrast === id} onClick={() => setDisplay({ contrast: id })}>
            {l}
          </button>
        ))}
      </div>
      <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
        Saved on this device only. If the text tires your eyes, try Large and High contrast.
      </span>
    </div>
  );
}

function SettingsPanel() {
  const ws = workspace.value;
  const india = useProviderStatus(data.india);
  const mode = tradeMode.value;
  const st = tradeStatus.value;
  const toggle = (k: keyof SyncState) => patchWorkspace({ sync: { ...ws.sync, [k]: !ws.sync[k] } });
  useEffect(() => {
    void refreshTradeStatus();
  }, []);
  return (
    <div style="padding:12px;display:flex;flex-direction:column;gap:16px">
      <div class="field" data-testid="settings-trade-mode">
        <label>Trading mode (set once per day)</label>
        <div class="trade-modes" role="group" aria-label="Trading mode">
          <button
            type="button"
            class={mode === 'paper' ? 'on' : ''}
            data-testid="settings-mode-paper"
            aria-pressed={mode === 'paper'}
            onClick={() => setDailyTradeMode('paper')}
          >
            Paper
          </button>
          <button
            type="button"
            class={`${mode === 'live' ? 'on ' : ''}live`}
            data-testid="settings-mode-live"
            aria-pressed={mode === 'live'}
            onClick={() => setDailyTradeMode('live')}
          >
            Live
          </button>
        </div>
        <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
          {mode === 'live'
            ? st && !st.enabled
              ? `Live selected for ${istTodayKey()}, but placing real orders is switched off on this server. Paper trading still works.`
              : `Live mode selected for today (${istTodayKey()}). Real orders placed from Option Chain go to your broker. Automatically resets to Paper tomorrow.`
            : 'Paper mode active — virtual balance, no real money used. Choose Live here once a day when ready.'}
        </span>
      </div>
      <div class="field">
        <label>Theme</label>
        <div class="seg">
          <button class={ws.theme === 'dark' ? 'on' : ''} onClick={() => patchWorkspace({ theme: 'dark' })}>
            <Moon size={13} /> Dark
          </button>
          <button class={ws.theme === 'light' ? 'on' : ''} onClick={() => patchWorkspace({ theme: 'light' })}>
            <Sun size={13} /> Light
          </button>
        </div>
      </div>
      <DisplayFields />
      <AppearanceFields />
      <div class="field">
        <label>Time zone (intraday axis)</label>
        <select class="select" value={ws.tz} onChange={(e) => patchWorkspace({ tz: (e.currentTarget as HTMLSelectElement).value })}>
          {TZS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
          Daily and weekly bars always use the exchange's own time zone.
        </span>
      </div>
      <div class="field">
        <label>Multi-chart sync</label>
        {(
          [
            ['crosshair', 'Crosshair'],
            ['time', 'Scroll & zoom (time)'],
            ['symbol', 'Symbol'],
            ['interval', 'Interval'],
          ] as [keyof SyncState, string][]
        ).map(([k, l]) => (
          <label key={k} class="check">
            <input type="checkbox" checked={ws.sync[k]} onChange={() => toggle(k)} />
            {l}
          </label>
        ))}
      </div>
      <div class="field">
        <label>Indian market feed</label>
        <div style="display:flex;align-items:center;gap:8px">
          <FeedBadge status={india} />
          <button class="btn" onClick={() => (dialog.value = 'connect')}>
            Connect broker
          </button>
        </div>
        <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
          Live NSE/BSE prices come from your own broker account (Upstox, Kotak Neo, Groww, Angel One) through the feed hub. Without one you get free prices about 15 minutes behind (Yahoo Finance, unofficial), always marked DELAYED. Your details are saved on this device only. Nothing is shown as live unless it really is.
        </span>
      </div>
      <div class="field">
        <label>Mobile &amp; desktop app</label>
        {isStandalone.value ? (
          <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
            Running as an installed app.
          </span>
        ) : canInstall.value ? (
          <button class="btn primary" onClick={() => void promptInstall()} data-testid="settings-install">
            <Download size={14} /> Install HD Chart app
          </button>
        ) : isIosSafari.value ? (
          <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
            On iPhone/iPad Safari: tap Share, then “Add to Home Screen” to install HD Chart as an app.
          </span>
        ) : (
          <span class="muted" style="font-size:calc(12px * var(--ts, 1))">
            Installable as an app via your browser menu (“Install app” / “Add to Home screen”) when opened over HTTPS.
          </span>
        )}
      </div>
      <div class="field">
        <label>About</label>
        <button class="btn" onClick={() => (dialog.value = 'about')}>
          <Info size={14} /> Data sources, limits & credits
        </button>
      </div>
      <div class="field">
        <label>Workspace</label>
        <button
          class="btn danger"
          onClick={() => {
            if (window.confirm('Reset layout, panels, watchlists and chart colours? Drawings and alerts are kept.')) mutate(() => defaultWorkspace());
          }}
        >
          Reset layout, watchlists & colours
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ container

export function Sidebar() {
  const tab = sideTab.value;
  const ws = workspace.value;
  void updatePanel;
  void ws;
  const T: { id: SideTab; label: string; icon: preact.JSX.Element }[] = [
    { id: 'watch', label: 'Watch', icon: <List size={15} /> },
    { id: 'oi', label: 'OI', icon: <BarChart3 size={15} /> },
    { id: 'positions', label: 'Positions', icon: <Activity size={15} /> },
    { id: 'trade', label: 'Chain', icon: <Layers size={15} /> },
    { id: 'settings', label: 'Settings', icon: <Settings size={15} /> },
  ];
  return (
    <aside class={`side${tab ? '' : ' closed'}`} aria-label="Side panel">
      <div class="tabs" role="tablist">
        {T.map((t) => (
          <button
            key={t.id}
            class={tab === t.id || (t.id === 'oi' && page.value === 'oi' && !isPhone()) ? 'on' : ''}
            role="tab"
            aria-selected={tab === t.id || (t.id === 'oi' && page.value === 'oi' && !isPhone())}
            onClick={() => {
              if (t.id === 'oi' && !isPhone()) {
                setPage('oi');
                sideTab.value = null;
              } else {
                sideTab.value = t.id;
              }
            }}
          >
            {t.icon} {t.label}
          </button>
        ))}
        <button style="flex:none;width:30px" aria-label="Close panel" onClick={() => (sideTab.value = null)}>
          <X size={15} />
        </button>
      </div>
      <div class="side-body">{tab === 'watch' ? <Watchlist /> : tab === 'oi' ? <OiTab /> : tab === 'positions' ? <SidebarPositions /> : tab === 'alerts' ? <AlertsPanel /> : tab === 'trade' ? <OptionChainTab /> : tab === 'settings' ? <SettingsPanel /> : null}</div>
      <span style="display:none">
        <Eye size={1} />
      </span>
    </aside>
  );
}
