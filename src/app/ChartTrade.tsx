// The Buy / Sell buttons under the symbol name on a chart. They open the Trade tab with a ticket for this chart's symbol and the side
// chosen — nothing is sent until the ticket's own button is pressed (and, for Live, reviewed). An index cannot be bought itself, so its
// buttons open the option chain (pick a call or put there); a future is chart-only for now (see docs/TRADING.md).

import { toast, openChain } from './store';
import { underlyingOf } from '../data/fno';
import type { SymbolInfo } from '../types';
import { draftOrder, tradeMode } from './trade';

export function ChartTradeButtons({ sym, panelId }: { sym: SymbolInfo; panelId: string }) {
  const index = sym.kind === 'index';
  const future = sym.kind === 'future';
  const mode = tradeMode.value;
  const go = (side: 'BUY' | 'SELL'): void => {
    if (index || future) {
      const u = underlyingOf(sym);
      if (u) openChain(u, panelId);
      toast(index ? 'Trade an option' : 'Futures orders are not available', index ? `An index cannot be bought itself — pick a ${sym.ticker} call or put and tap ${side === 'BUY' ? 'Buy' : 'Sell'}.` : 'Trade this underlying’s options from the chain, or its shares.', 'info');
      return;
    }
    draftOrder({ symId: sym.id, side });
  };
  const hint = (side: 'Buy' | 'Sell'): string => (index ? `${side} an option of ${sym.ticker} (opens the option chain)` : future ? 'Futures orders are not available yet' : `${side} ${sym.ticker} — opens the ticket (${mode === 'paper' ? 'Paper' : 'Live'})`);
  return (
    <div class="row chart-trade" data-testid="chart-trade" role="group" aria-label={`Trade ${sym.ticker}`}>
      <button class="ct buy" data-testid="chart-buy" title={hint('Buy')} aria-label={`Buy ${sym.ticker}`} onClick={() => go('BUY')}>
        Buy
      </button>
      <button class="ct sell" data-testid="chart-sell" title={hint('Sell')} aria-label={`Sell ${sym.ticker}`} onClick={() => go('SELL')}>
        Sell
      </button>
    </div>
  );
}
