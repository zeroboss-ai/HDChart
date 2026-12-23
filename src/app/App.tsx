import { useEffect } from 'preact/hooks';
import { BarChart3, CandlestickChart, Gauge, Layers, List, Settings, X } from 'lucide-preact';
import { applyAppearance } from '../state/appearance';
import { display } from '../state/display';
import { workspace } from '../state/workspace';
import { startAlertRuntime } from './alertsRuntime';
import { ChartPanel } from './ChartPanel';
import { AboutDialog, AlertDialog } from './Dialogs';
import { ConnectDialog } from './ConnectDialog';
import { AiStudio } from './AiStudio';
import { IndicatorDialog } from './IndicatorDialog';
import { OptionChain } from './OptionChain';
import { liveOrders, refreshLiveLists } from './trade';
import { Sidebar } from './Sidebar';
import { SymbolSearch } from './SymbolSearch';
import { DrawingHint, DrawingToolbar } from './Toolbar';
import { TopBar } from './TopBar';
import { OiPage } from './OiPage';
import { TraderPage } from './trader/TraderPage';
import { startSmartBack } from './smartBack';
import { activeController, brokerEpoch, controllers, data, dialog, dismissToast, mobileDraw, openSearch, page, setPage, sideTab, toasts } from './store';
import { clearLiveState, refreshTradeStatus, restoreSavedProxy, startPaperRuntime, syncConnectedAccounts } from './trade';
import { useTabTitle } from './tabTitle';

function Toasts() {
  const list = toasts.value;
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`} onClick={() => dismissToast(t.id)}>
          <div class="toast-head">
            <b>{t.title}</b>
            <button
              type="button"
              class="toast-x"
              aria-label="Dismiss"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast(t.id);
              }}
            >
              <X size={13} />
            </button>
          </div>
          {t.body ? <span class="muted">{t.body}</span> : null}
          {t.action ? (
            <button
              class="toast-act"
              data-testid="toast-action"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast(t.id);
                t.action?.run();
              }}
            >
              {t.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export function App() {
  const ws = workspace.value;
  const dlg = dialog.value;
  const tab = sideTab.value;
  const pg = page.value;
  useTabTitle();

  // theme (and the text size / contrast choice): set the attributes first, then let each chart re-read the CSS variables and its text size
  const disp = display.value;
  useEffect(() => {
    document.documentElement.dataset.theme = ws.theme;
    applyAppearance(document.documentElement, ws.appearance);
    const id = requestAnimationFrame(() => {
      for (const c of controllers.values()) c.applyTheme();
    });
    return () => cancelAnimationFrame(id);
  }, [ws.theme, ws.appearance, disp.size, disp.contrast]);

  useEffect(() => startAlertRuntime(), []);

  // paper orders keep working (filling, marking positions) while the Trade tab is closed
  useEffect(() => startPaperRuntime(), []);
  // the chart draws live orders and positions: once the Trade tab has loaded them, keep them fresh even when that tab is closed
  const hasLiveLists = liveOrders.value !== null;
  useEffect(() => {
    if (!hasLiveLists) return;
    const id = setInterval(() => void refreshLiveLists(), 20_000);
    return () => clearInterval(id);
  }, [hasLiveLists]);

  // keep connectedAccounts synced with hub session changes, and clear live state only when all broker accounts disconnect
  useEffect(() => {
    syncConnectedAccounts(data.india.client.session);
    const offClient = data.india.client.onChange(() => {
      syncConnectedAccounts(data.india.client.session);
    });
    const offPersonal = data.personal.onChange(() => {
      syncConnectedAccounts(data.india.client.session);
      const phase = data.personal.state.phase;
      if (phase === 'connected' || phase === 'idle') brokerEpoch.value++;
      if (phase === 'connected') void refreshTradeStatus().then(() => restoreSavedProxy());
      // only a signed-out state wipes live data: while a sign-in is in progress (or just failed) the visitor stays on the Live tab they came from
      else if (phase === 'idle') clearLiveState();
    });
    return () => {
      offClient();
      offPersonal();
    };
  }, []);

  // phone Back button: peel one layer (dialog → drawing sheet → chart) and land on the watchlist before leaving the app
  useEffect(() => startSmartBack(), []);

  // sign in to a remembered broker by itself (careful: never repeats a refused login — see data/personal.ts)
  useEffect(() => {
    data.personal.start();
    return () => data.personal.stop();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch({ kind: 'panel', panelId: workspace.peek().active });
      } else if (e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        activeController()?.scrollToLatest();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div class={`shell${pg === 'oi' ? ' oi-full' : ''}`}>
      <TopBar />
      {pg === 'oi' ? null : <DrawingToolbar />}
      <main class="main">
        {pg === 'trader' ? (
          <TraderPage />
        ) : pg === 'oi' ? (
          <OiPage />
        ) : (
          <div class={`grid l-${ws.layout}`}>
            {ws.panels.map((p) => (
              <ChartPanel key={p.id} panel={p} single={ws.panels.length === 1} />
            ))}
          </div>
        )}
        <DrawingHint />
        {mobileDraw.value ? (
          <div class="mobile-draw">
            <DrawingToolbar vertical={false} />
          </div>
        ) : null}
      </main>
      <Sidebar />
      <nav class="bottom-nav" aria-label="Main">
        <button class={tab === 'watch' ? 'on' : ''} onClick={() => ((sideTab.value = 'watch'), (mobileDraw.value = false))}>
          <List size={20} />
          Watch
        </button>
        <button class={!tab && pg === 'chart' ? 'on' : ''} data-testid="nav-chart" onClick={() => ((sideTab.value = null), (mobileDraw.value = false), setPage('chart'))}>
          <CandlestickChart size={20} />
          Chart
        </button>
        <button class={!tab && pg === 'trader' ? 'on' : ''} data-testid="nav-trader" onClick={() => ((sideTab.value = null), (mobileDraw.value = false), setPage('trader'))}>
          <Gauge size={20} />
          Trader
        </button>
        <button class={tab === 'oi' ? 'on' : ''} data-testid="nav-oi" onClick={() => ((sideTab.value = 'oi'), (mobileDraw.value = false))}>
          <BarChart3 size={20} />
          OI
        </button>
        <button class={tab === 'trade' ? 'on' : ''} data-testid="nav-trade" onClick={() => ((sideTab.value = 'trade'), (mobileDraw.value = false))}>
          <Layers size={20} />
          Chain
        </button>
        <button class={tab === 'settings' ? 'on' : ''} onClick={() => ((sideTab.value = 'settings'), (mobileDraw.value = false))}>
          <Settings size={20} />
          More
        </button>
      </nav>
      {dlg === 'search' ? <SymbolSearch /> : null}
      {dlg === 'indicators' ? <IndicatorDialog /> : null}
      {dlg === 'ai' ? <AiStudio /> : null}
      {dlg === 'alert' ? <AlertDialog /> : null}
      {dlg === 'connect' ? <ConnectDialog /> : null}
      {dlg === 'chain' ? <OptionChain /> : null}
      {dlg === 'about' ? <AboutDialog /> : null}
      <Toasts />
    </div>
  );
}
