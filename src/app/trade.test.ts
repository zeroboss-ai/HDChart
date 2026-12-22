import { describe, expect, it } from 'vitest';
import type { ConnectedInfo } from '../../shared/protocol';
import { orderAccountsWithSelected, pickAccount } from './trade';

const ACCS: ConnectedInfo[] = [
  { id: 'a1', broker: 'kotak', name: 'Kotak Neo', label: 'Kotak Neo · Main', active: true, tradeSupported: true },
  { id: 'a2', broker: 'kotak', name: 'Kotak Neo', label: 'Kotak Neo · HUF', active: false, tradeSupported: true },
  { id: 'a3', broker: 'angel', name: 'Angel One', label: 'Angel One · A12345', active: false, tradeSupported: true },
];

describe('multi-account trade selection', () => {
  it('picks by exact account id first, then label, then falls back to the first account', () => {
    expect(pickAccount(ACCS, 'a2', 'Kotak Neo · Main')?.id).toBe('a2');
    // After a server restart/reconnect, account id changes while label stays the same
    expect(pickAccount(ACCS, 'stale-id', 'Angel One · A12345')?.id).toBe('a3');
    expect(pickAccount(ACCS, 'gone', 'Unknown')?.id).toBe('a1');
    expect(pickAccount([], 'a1', 'Kotak Neo · Main')).toBeUndefined();
  });

  it('orders the selected/last-used account on top of the dropdown', () => {
    const sel = pickAccount(ACCS, 'a2', null);
    expect(orderAccountsWithSelected(ACCS, sel).map((a) => a.id)).toEqual(['a2', 'a1', 'a3']);
    const angel = pickAccount(ACCS, null, 'angel one · a12345');
    expect(orderAccountsWithSelected(ACCS, angel).map((a) => a.id)).toEqual(['a3', 'a1', 'a2']);
  });
});
