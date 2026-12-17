// The Paper | Live switch. Used in the strip on a computer and in the bottom bar on a phone (the ids differ so each can be found on its own).

import { tradeMode } from '../trade';

export function ModeSeg({ ids }: { ids: { paper: string; live: string } }) {
  const mode = tradeMode.value;
  return (
    <div class="tm-seg" role="group" aria-label="Order mode">
      <button class={mode === 'paper' ? 'on' : ''} aria-pressed={mode === 'paper'} data-testid={ids.paper} onClick={() => (tradeMode.value = 'paper')}>
        Paper
      </button>
      <button class={`${mode === 'live' ? 'on ' : ''}live`} aria-pressed={mode === 'live'} data-testid={ids.live} onClick={() => (tradeMode.value = 'live')}>
        Live
      </button>
    </div>
  );
}
