// Trader Mode on a phone: the chart on top (small, medium or large — or hidden), the other panels as tabs underneath, and a bar with the open
// profit and loss that is always in reach. Which tabs there are and how big the chart is can be changed with ⋯ and is remembered.

import { useEffect, useState } from 'preact/hooks';
import { MoreHorizontal } from 'lucide-preact';
import { WIDGET_INFO, CHART_SIZES, PHONE_TAB_WIDGETS, type ChartSize, type WidgetId } from '../../trader/layout';
import { closeRequest } from '../../trader/strategy';
import { MenuItem, Popover, usePopover } from '../ui';
import { toast } from '../store';
import { paperBook, tradeMode } from '../trade';
import { signed, tone } from './fmt';
import { ModeSeg } from './ModeSeg';
import { useOpenPnl, useTrader } from './session';
import { commitPhone, phoneLayout } from './state';
import { WIDGET_VIEWS, ChartWidget } from './widgets';
import { parseContractId } from '../../data/fno';

const SIZE_LABEL: Record<ChartSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

export function PhoneTrader() {
  const t = useTrader();
  const lay = phoneLayout.value;
  const menu = usePopover();
  const pnl = useOpenPnl();
  const [tab, setTab] = useState<WidgetId | null>(lay.tabs[0] ?? null);
  useEffect(() => {
    if (!lay.tabs.includes(tab as WidgetId)) setTab(lay.tabs[0] ?? null);
  }, [lay.tabs.join('|')]);

  const toggleTab = (w: WidgetId): void => {
    const has = lay.tabs.includes(w);
    commitPhone({ ...lay, tabs: has ? lay.tabs.filter((x) => x !== w) : [...lay.tabs, w] });
    if (!has) setTab(w);
  };
  const closeAll = (): void => {
    const mine = paperBook.state.positions.filter((p) => parseContractId(p.sym)?.underlying === t.under);
    const items = mine.map((p) => ({ req: closeRequest(p), last: t.ltp(p.sym) }));
    if (items.length === 0) return;
    if (items.some((i) => i.last === undefined)) {
      toast('No price yet', 'One of the positions has no price yet.', 'warn');
      return;
    }
    const r = paperBook.placeMany(items);
    if (r.ok) toast('Closed', `${items.length} position${items.length === 1 ? '' : 's'} closed (paper)`);
    else toast('Could not close all', r.message, 'warn');
  };
  const Body = tab ? WIDGET_VIEWS[tab].Body : null;

  return (
    <div class="tm-phone" data-testid="tm-phone">
      {lay.showChart ? (
        <div class={`tm-pchart ${lay.chart}`} data-testid="tm-pchart">
          <ChartWidget />
        </div>
      ) : null}
      <div class="tm-tabs" role="tablist" aria-label="Trader panels">
        {lay.tabs.map((w) => (
          <button key={w} role="tab" aria-selected={tab === w} class={tab === w ? 'on' : ''} data-testid={`tm-tab-${w}`} onClick={() => setTab(w)}>
            {WIDGET_INFO[w].short}
          </button>
        ))}
        <button class="tm-tabs-more" aria-label="Change the chart size and the tabs" title="Chart size and tabs" data-testid="tm-phone-menu" onClick={menu.toggle}>
          <MoreHorizontal size={18} />
        </button>
      </div>
      <Popover rect={menu.rect} onClose={menu.close} align="right">
        <div class="dk-menu" data-testid="tm-phone-menu-body">
          <div class="menu-title">Chart</div>
          <MenuItem on={lay.showChart} onClick={() => commitPhone({ ...lay, showChart: !lay.showChart })}>
            <span data-testid="tm-phone-showchart">Show the chart</span>
          </MenuItem>
          {CHART_SIZES.map((s) => (
            <MenuItem key={s} on={lay.chart === s && lay.showChart} onClick={() => commitPhone({ ...lay, chart: s, showChart: true })}>
              <span data-testid={`tm-phone-size-${s}`}>{SIZE_LABEL[s]} chart</span>
            </MenuItem>
          ))}
          <div class="menu-title">Tabs</div>
          {PHONE_TAB_WIDGETS.map((w) => (
            <MenuItem key={w} on={lay.tabs.includes(w)} onClick={() => toggleTab(w)}>
              <span data-testid={`tm-phone-tab-${w}`}>{WIDGET_INFO[w].title}</span>
            </MenuItem>
          ))}
        </div>
      </Popover>
      <div class="tm-pbody" data-testid="tm-pbody">
        {Body ? <Body /> : <div class="tw-empty">No tabs. Tap ⋯ to add some.</div>}
      </div>
      <div class="tm-pbar" data-testid="tm-pbar">
        <span>
          Open P&amp;L{' '}
          <b class={`num ${tone(pnl.total)}`} data-testid="tm-pbar-pnl">
            {pnl.n === 0 ? '–' : signed(pnl.total)}
          </b>
        </span>
        <ModeSeg ids={{ paper: 'tm-pmode-paper', live: 'tm-pmode-live' }} />
        <button class="btn" data-testid="tm-pbar-closeall" disabled={pnl.n === 0 || tradeMode.value !== 'paper'} onClick={closeAll}>
          Close all
        </button>
      </div>
    </div>
  );
}
