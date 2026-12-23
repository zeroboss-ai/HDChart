import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../ai/store';
import { SAVED_ACCOUNTS_KEY, SavedAccountsStore } from './savedAccounts';

describe('SavedAccountsStore', () => {
  it('stores multiple accounts of the same broker separately without dropping details', async () => {
    const storage = new MemoryStorage();
    const s = new SavedAccountsStore({ storage, now: () => 1_000, iterations: 1000 });

    const a1 = await s.save({
      broker: 'kotak',
      brokerName: 'Kotak Neo',
      fields: { consumerKey: 'CK1', mobile: '9876543210', ucc: 'ABC12', mpin: '1111' },
      alias: 'Main',
      loginMode: 'daily',
    });
    const a2 = await s.save({
      broker: 'kotak',
      brokerName: 'Kotak Neo',
      fields: { consumerKey: 'CK2', mobile: '9999999999', ucc: 'XYZ99', mpin: '2222' },
      alias: 'HUF',
      loginMode: 'daily',
    });
    const a3 = await s.save({
      broker: 'angel',
      brokerName: 'Angel One',
      fields: { apiKey: 'AK1', clientCode: 'A12345', pin: '3333', totp: 'JBSWY3DPEHPK3PXP' },
      loginMode: 'auto',
    });

    const reload = new SavedAccountsStore({ storage, iterations: 1000 });
    expect(reload.list().map((x) => x.label)).toEqual(['Angel One · A12345', 'Kotak Neo · HUF', 'Kotak Neo · Main']);
    expect(await reload.open(a1!.id)).toEqual({ consumerKey: 'CK1', mobile: '9876543210', ucc: 'ABC12', mpin: '1111' });
    expect(await reload.open(a2!.id)).toEqual({ consumerKey: 'CK2', mobile: '9999999999', ucc: 'XYZ99', mpin: '2222' });
    expect(await reload.open(a3!.id)).toMatchObject({ clientCode: 'A12345', totp: 'JBSWY3DPEHPK3PXP' });

    reload.forget(a1!.id);
    expect(reload.list().map((x) => x.label)).toEqual(['Angel One · A12345', 'Kotak Neo · HUF']);
    expect(storage.getItem(SAVED_ACCOUNTS_KEY)).not.toContain('ABC12');
  });

  it('encrypts saved account details when passphrase is provided', async () => {
    const storage = new MemoryStorage();
    const s = new SavedAccountsStore({ storage, iterations: 1000 });
    const p = await s.save({
      broker: 'kotak',
      brokerName: 'Kotak Neo',
      fields: { consumerKey: 'SECRETKEY', mobile: '9876543210', ucc: 'ABC12', mpin: '4321' },
      loginMode: 'daily',
      passphrase: 'correct horse battery',
    });
    const raw = storage.getItem(SAVED_ACCOUNTS_KEY)!;
    expect(raw).not.toContain('SECRETKEY');
    expect(raw).not.toContain('4321');
    const reload = new SavedAccountsStore({ storage, iterations: 1000 });
    expect(reload.isReadable(p!.id)).toBe(false);
    expect(await reload.open(p!.id, 'correct horse battery')).toMatchObject({ ucc: 'ABC12', mpin: '4321' });
  });
});
