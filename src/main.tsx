import { render } from 'preact';
import './styles/theme.css';
import './styles/app.css';
import './styles/extra.css';
import './styles/trade.css';
import './styles/trader.css';
import { App } from './app/App';
import { scriptIndicators, scriptStore } from './ai/runtime';
import { applyAppearance } from './state/appearance';
import { initDisplay } from './state/display';
import { initWorkspace, workspace } from './state/workspace';
import { activeController } from './app/store';
import { activeManager } from './app/drawingsHook';
import { initPwa } from './app/pwa';

initWorkspace();
document.documentElement.dataset.theme = workspace.value.theme;
initDisplay(); // text size, number font, contrast: before the first paint, so the page does not jump
applyAppearance(document.documentElement, workspace.value.appearance); // before the first paint, so there is no flash of the default colours

// Tiny read-only handle for debugging / automated browser tests (no mutation, no secrets).
(window as unknown as { __zt?: unknown }).__zt = {
  ready: true,
  /** state of the saved indicator scripts (name + loading / ok / error) */
  custom: () => scriptStore.list().map((s) => ({ id: s.id, name: s.name, ...scriptIndicators.status('custom:' + s.id) })),
  range: () => activeController()?.getVisibleTimeRange() ?? null,
  bars: () => activeController()?.candles().length ?? 0,
  lastTime: () => activeController()?.candles().at(-1)?.t ?? 0,
  replay: () => activeController()?.replayInfo.value ?? null,
  /** zoom so the last n bars fill the pane (view only; used by browser tests) */
  showLastBars: (n: number) => {
    const c = activeController();
    const len = c?.candles().length ?? 0;
    if (c && len) c.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - n), to: len + 1 });
  },
  flow: () => activeController()?.debugFlow() ?? null,
  /** drawings on the active chart / layout of the selected one (read-only, for browser tests) */
  drawings: () => activeManager()?.getDrawings() ?? [],
  drawing: (id?: string) => activeManager()?.debugLayout(id) ?? null,
  /** compare-symbol line state (read-only, for browser tests) */
  compare: () => activeController()?.debugCompare() ?? null,
  /** colours and grid lines the chart is actually using (read-only, for browser tests) */
  appearance: () => activeController()?.debugAppearance() ?? null,
  /** pixel y of a price in the active chart pane (browser tests aim drags with it) */
  priceY: (p: number) => activeController()?.priceToY(p) ?? null,
  coord: (l: number) => {
    const ts = activeController()?.chart.timeScale();
    return ts ? { x: ts.logicalToCoordinate(l as never), range: ts.getVisibleLogicalRange(), w: ts.width() } : null;
  },
  scrollOpts: () => {
    const o = activeController()?.chart.options();
    return o ? { scroll: o.handleScroll, scale: o.handleScale } : null;
  },
};

initPwa();
render(<App />, document.getElementById('app')!);
