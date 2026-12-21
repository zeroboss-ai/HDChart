import { Bell, Download, Info, LayoutGrid, Layers, Link2, Maximize2, Moon, PanelRight, Search, Sparkles, Sun } from 'lucide-preact';
import { LAYOUTS, activePanel, patchWorkspace, setLayout, workspace, type LayoutId, type SyncState } from '../state/workspace';
import { BRAND } from '../brand';
import { BrandName, Logo } from './Logo';
import { alertList } from './alertsRuntime';
import { canInstall, promptInstall } from './pwa';
import { dialog, openChain, openSearch, openStudio, page, setPage, sideTab } from './store';
import { MenuItem, Popover, usePopover } from './ui';

export function TopBar() {
  const ws = workspace.value;
  const p = activePanel.value;
  const layoutMenu = usePopover();
  const syncMenu = usePopover();
  const activeAlerts = alertList.value.filter((a) => a.status === 'active').length;
  const toggle = (k: keyof SyncState) => patchWorkspace({ sync: { ...ws.sync, [k]: !ws.sync[k] } });
  const anySync = Object.values(ws.sync).some(Boolean);

  const fullscreen = () => {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    } catch {
      /* not allowed */
    }
  };

  return (
    <header class="topbar">
      <div class="brand" title={BRAND.name}>
        <Logo size={22} />
        <BrandName />
      </div>
      <span class="sep" />
      <button class="btn search-btn" onClick={() => openSearch({ kind: 'panel', panelId: p.id })} aria-label="Search symbols">
        <Search size={15} />
        <span class="hide-sm" style="flex:1;text-align:left">
          {p.symbolId.split(':')[1]} — search…
        </span>
        <span class="tag hide-sm">Ctrl K</span>
      </button>
      <div class="page-seg hide-sm" role="tablist" aria-label="Page">
        <button role="tab" aria-selected={page.value === 'chart'} class={page.value === 'chart' ? 'on' : ''} data-testid="page-chart" onClick={() => setPage('chart')}>
          Chart
        </button>
        <button role="tab" aria-selected={page.value === 'trader'} class={page.value === 'trader' ? 'on' : ''} data-testid="page-trader" title="Trader Mode: chart, option chain, positions and straddle on one page" onClick={() => setPage('trader')}>
          Trader
        </button>
        <button role="tab" aria-selected={page.value === 'oi'} class={page.value === 'oi' ? 'on' : ''} data-testid="page-oi" title="Full-screen Open Interest analysis" onClick={() => (setPage('oi'), (sideTab.value = null))}>
          OI
        </button>
      </div>
      <span class="spacer" />
      <button class={`pill hide-sm${page.value !== 'chart' ? ' dim' : ''}`} onClick={layoutMenu.toggle} title="Chart layout">
        <LayoutGrid size={16} />
        <span>{LAYOUTS[ws.layout].label}</span>
      </button>
      <Popover rect={layoutMenu.rect} onClose={layoutMenu.close} align="right">
        {(Object.keys(LAYOUTS) as LayoutId[]).map((id) => (
          <MenuItem key={id} on={ws.layout === id} onClick={() => (setLayout(id), layoutMenu.close())}>
            {LAYOUTS[id].label}
          </MenuItem>
        ))}
      </Popover>
      <button class={`ibtn hide-sm${anySync ? ' on' : ''}`} onClick={syncMenu.toggle} aria-label="Sync between charts" title="Sync between charts">
        <Link2 size={17} />
      </button>
      <Popover rect={syncMenu.rect} onClose={syncMenu.close} align="right">
        <div class="menu-title">Sync across charts</div>
        {(
          [
            ['crosshair', 'Crosshair'],
            ['time', 'Scroll & zoom'],
            ['symbol', 'Symbol'],
            ['interval', 'Interval'],
          ] as [keyof SyncState, string][]
        ).map(([k, l]) => (
          <MenuItem key={k} on={ws.sync[k]} onClick={() => toggle(k)} k={ws.sync[k] ? 'On' : 'Off'}>
            {l}
          </MenuItem>
        ))}
      </Popover>
      <button class="ibtn hide-sm" onClick={() => openChain(null, p.id)} aria-label="Futures and options" title="Futures & options — option chain" data-testid="open-chain">
        <Layers size={17} />
      </button>
      <button class="ibtn" onClick={() => openStudio()} aria-label="AI indicator studio" title="AI indicator studio — build your own indicator">
        <Sparkles size={17} />
      </button>
      <button class="ibtn" onClick={() => (sideTab.value = sideTab.value === 'alerts' ? null : 'alerts')} aria-label="Alerts" title="Alerts" style="position:relative">
        <Bell size={17} />
        {activeAlerts > 0 ? <span class="count-dot">{activeAlerts}</span> : null}
      </button>
      <button class="ibtn" onClick={() => patchWorkspace({ theme: ws.theme === 'dark' ? 'light' : 'dark' })} aria-label="Toggle theme" title="Toggle theme">
        {ws.theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      {canInstall.value ? (
        <button class="ibtn" onClick={() => void promptInstall()} aria-label="Install app" title="Install HD Chart app" data-testid="install-app">
          <Download size={17} />
        </button>
      ) : null}
      <button class="ibtn hide-sm" onClick={fullscreen} aria-label="Fullscreen" title="Fullscreen">
        <Maximize2 size={16} />
      </button>
      <button class="ibtn hide-sm" onClick={() => (dialog.value = 'about')} aria-label="About" title="About & data sources">
        <Info size={17} />
      </button>
      <button class={`ibtn hide-sm${sideTab.value ? ' on' : ''}`} onClick={() => (sideTab.value = sideTab.value ? null : 'watch')} aria-label="Toggle side panel" title="Side panel">
        <PanelRight size={17} />
      </button>
    </header>
  );
}
