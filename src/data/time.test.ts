import { describe, it, expect } from 'vitest';
import { barOpen, barEnd, isTradingTime, isTickAccepted, istParts, barsPerDay, marketPhase } from './time';

const ist = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) =>
  Date.UTC(y, mo - 1, d, h, mi, s) / 1000 - 19800;
const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s) / 1000;

describe('istParts', () => {
  it('computes day start, offset and weekday', () => {
    // Monday 15 Jan 2024 10:30 IST
    const p = istParts(ist(2024, 1, 15, 10, 30));
    expect(p.dayStart).toBe(ist(2024, 1, 15));
    expect(p.offset).toBe(10 * 3600 + 1800);
    expect(p.dow).toBe(1);
  });
  it('IST date differs from UTC date late in the UTC day', () => {
    // 20:00 UTC on Sunday 14 Jan is 01:30 IST Monday 15 Jan
    const p = istParts(utc(2024, 1, 14, 20, 0));
    expect(p.dow).toBe(1);
    expect(p.dayStart).toBe(ist(2024, 1, 15));
  });
});

describe('barOpen — NSE', () => {
  it('aligns 5m bars to 09:15', () => {
    expect(barOpen('nse', '5m', ist(2024, 1, 15, 9, 15, 0))).toBe(ist(2024, 1, 15, 9, 15));
    expect(barOpen('nse', '5m', ist(2024, 1, 15, 9, 19, 59))).toBe(ist(2024, 1, 15, 9, 15));
    expect(barOpen('nse', '5m', ist(2024, 1, 15, 9, 20, 0))).toBe(ist(2024, 1, 15, 9, 20));
  });
  it('1h bars open at :15 and the last one is the 15:15 stub', () => {
    expect(barOpen('nse', '1h', ist(2024, 1, 15, 10, 14, 59))).toBe(ist(2024, 1, 15, 9, 15));
    expect(barOpen('nse', '1h', ist(2024, 1, 15, 10, 15, 0))).toBe(ist(2024, 1, 15, 10, 15));
    expect(barOpen('nse', '1h', ist(2024, 1, 15, 15, 29, 0))).toBe(ist(2024, 1, 15, 15, 15));
    expect(barEnd('nse', '1h', ist(2024, 1, 15, 15, 15))).toBe(ist(2024, 1, 15, 15, 30));
    expect(barEnd('nse', '1h', ist(2024, 1, 15, 9, 15))).toBe(ist(2024, 1, 15, 10, 15));
  });
  it('4h bars: 09:15 and 13:15', () => {
    expect(barOpen('nse', '4h', ist(2024, 1, 15, 12, 0))).toBe(ist(2024, 1, 15, 9, 15));
    expect(barOpen('nse', '4h', ist(2024, 1, 15, 13, 15))).toBe(ist(2024, 1, 15, 13, 15));
    expect(barOpen('nse', '4h', ist(2024, 1, 15, 15, 0))).toBe(ist(2024, 1, 15, 13, 15));
  });
  it('rejects pre-open, post-close and weekends', () => {
    expect(barOpen('nse', '5m', ist(2024, 1, 15, 9, 14, 59))).toBeNull();
    expect(barOpen('nse', '5m', ist(2024, 1, 15, 15, 36, 0))).toBeNull();
    expect(barOpen('nse', '5m', ist(2024, 1, 13, 11, 0))).toBeNull(); // Saturday
    expect(barOpen('nse', '1d', ist(2024, 1, 14, 11, 0))).toBeNull(); // Sunday
  });
  it('folds closing-auction ticks (15:30–15:35) into the last bar', () => {
    expect(barOpen('nse', '5m', ist(2024, 1, 15, 15, 30, 30))).toBe(ist(2024, 1, 15, 15, 25));
    expect(isTradingTime('nse', ist(2024, 1, 15, 15, 30, 30))).toBe(false);
    expect(isTickAccepted('nse', ist(2024, 1, 15, 15, 30, 30))).toBe(true);
  });
  it('daily bars open at IST midnight; weekly at Monday IST midnight', () => {
    expect(barOpen('nse', '1d', ist(2024, 1, 17, 13, 0))).toBe(ist(2024, 1, 17));
    expect(barOpen('nse', '1w', ist(2024, 1, 19, 13, 0))).toBe(ist(2024, 1, 15)); // Friday → Monday
    expect(barOpen('nse', '1w', ist(2024, 1, 15, 9, 20))).toBe(ist(2024, 1, 15));
  });
  it('is idempotent: the open of an open is itself', () => {
    for (const iv of ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'] as const) {
      const o = barOpen('nse', iv, ist(2024, 1, 16, 11, 7, 33))!;
      expect(barOpen('nse', iv, o)).toBe(o);
    }
  });
});

describe('barOpen — 24/7 (crypto/sim)', () => {
  it('floors to UTC multiples', () => {
    expect(barOpen('crypto24x7', '5m', utc(2024, 1, 15, 10, 7, 20))).toBe(utc(2024, 1, 15, 10, 5));
    expect(barOpen('crypto24x7', '4h', utc(2024, 1, 15, 10, 7, 20))).toBe(utc(2024, 1, 15, 8, 0));
    expect(barOpen('crypto24x7', '1d', utc(2024, 1, 15, 23, 59, 59))).toBe(utc(2024, 1, 15));
  });
  it('weekly bars start Monday 00:00 UTC', () => {
    expect(barOpen('crypto24x7', '1w', utc(2024, 1, 20, 12, 0))).toBe(utc(2024, 1, 15)); // Saturday → Mon 15 Jan
    expect(barOpen('crypto24x7', '1w', utc(2024, 1, 15, 0, 0, 0))).toBe(utc(2024, 1, 15));
    expect(barOpen('crypto24x7', '1w', utc(2024, 1, 14, 23, 59, 59))).toBe(utc(2024, 1, 8));
  });
  it('never returns null and barEnd adds one interval', () => {
    const o = barOpen('sim24x7', '15m', utc(2024, 1, 14, 3, 3, 3))!;
    expect(o).not.toBeNull();
    expect(barEnd('sim24x7', '15m', o)).toBe(o + 900);
  });
});

describe('misc', () => {
  it('barsPerDay is sensible', () => {
    expect(barsPerDay('crypto24x7', '1h')).toBe(24);
    expect(barsPerDay('nse', '5m')).toBeCloseTo((75 * 5) / 7, 6);
  });
  it('marketPhase', () => {
    expect(marketPhase('crypto24x7', 0)).toBe('always');
    expect(marketPhase('nse', ist(2024, 1, 15, 11, 0) * 1000)).toBe('open');
    expect(marketPhase('nse', ist(2024, 1, 15, 17, 0) * 1000)).toBe('closed');
  });
  it('forex is open round the clock on weekdays and closed from Friday 22:00 UTC to Sunday 22:00 UTC', () => {
    const u = (d: number, h: number, m = 0) => Date.UTC(2024, 0, d, h, m);
    expect(marketPhase('fx24x5', u(17, 3))).toBe('always'); // Wednesday night
    expect(marketPhase('fx24x5', u(19, 21, 59))).toBe('always'); // Friday just before the close
    expect(marketPhase('fx24x5', u(19, 22))).toBe('closed');
    expect(marketPhase('fx24x5', u(20, 12))).toBe('closed'); // Saturday
    expect(marketPhase('fx24x5', u(21, 21, 59))).toBe('closed');
    expect(marketPhase('fx24x5', u(21, 22))).toBe('always'); // Sunday evening
    expect(barOpen('fx24x5', '1d', u(17, 15) / 1000)).toBe(u(17, 0) / 1000); // daily bars are UTC days
  });
});

// ---- US / world exchanges: the exchange's own time zone, daylight saving included
const ny = (y: number, mo: number, d: number, h = 0, mi = 0) => {
  // wall-clock New York time → UNIX seconds (EST = UTC−5, EDT = UTC−4 — the caller says which date it is)
  const edt = Date.UTC(y, mo - 1, d) >= Date.UTC(y, 2, 8) && Date.UTC(y, mo - 1, d) < Date.UTC(y, 10, 1);
  return Date.UTC(y, mo - 1, d, h + (edt ? 4 : 5), mi) / 1000;
};

describe('US / world exchange sessions', () => {
  it('trades 09:30–16:00 New York, in winter and in summer (the UTC hour moves, the local hour does not)', () => {
    expect(isTradingTime('us', ny(2026, 1, 15, 9, 30))).toBe(true);
    expect(isTradingTime('us', ny(2026, 1, 15, 15, 59))).toBe(true);
    expect(isTradingTime('us', ny(2026, 1, 15, 16, 0))).toBe(false);
    expect(isTradingTime('us', ny(2026, 1, 15, 9, 29))).toBe(false);
    expect(isTradingTime('us', ny(2026, 7, 15, 9, 30))).toBe(true); // EDT
    expect(isTradingTime('us', ny(2026, 7, 15, 9, 29))).toBe(false);
    expect(isTradingTime('us', ny(2026, 1, 17, 11, 0))).toBe(false); // Saturday
  });

  it('aligns intraday bars to the exchange open (1h = 09:30, 10:30 …) and clips the last bar at the close', () => {
    expect(barOpen('us', '1h', ny(2026, 1, 15, 10, 45))).toBe(ny(2026, 1, 15, 10, 30));
    expect(barOpen('us', '1h', ny(2026, 7, 15, 10, 45))).toBe(ny(2026, 7, 15, 10, 30));
    expect(barOpen('us', '5m', ny(2026, 7, 15, 9, 32))).toBe(ny(2026, 7, 15, 9, 30));
    expect(barOpen('us', '1h', ny(2026, 1, 15, 8, 0))).toBeNull(); // pre-market is not shown
    expect(barEnd('us', '1h', ny(2026, 1, 15, 15, 30))).toBe(ny(2026, 1, 15, 16, 0)); // the 6.5-hour day ends with a half-hour bar
  });

  it('stamps a daily bar at the exchange’s local midnight and a weekly bar on Monday 00:00 local, across the daylight-saving switch', () => {
    expect(barOpen('us', '1d', ny(2026, 1, 15, 11, 0))).toBe(ny(2026, 1, 15, 0, 0));
    expect(barOpen('us', '1d', ny(2026, 7, 15, 11, 0))).toBe(ny(2026, 7, 15, 0, 0));
    expect(barOpen('us', '1w', ny(2026, 3, 6, 11, 0))).toBe(ny(2026, 3, 2, 0, 0)); // Friday → that Monday
    // the week of the US clocks going forward (Sun 8 Mar 2026) is 7 days minus an hour long
    const mon = ny(2026, 3, 2, 0, 0);
    const nextMon = ny(2026, 3, 9, 0, 0);
    expect(nextMon - mon).toBe(7 * 86400 - 3600);
    expect(barEnd('us', '1w', mon)).toBe(nextMon);
    expect(barEnd('us', '1d', ny(2026, 3, 6, 0, 0))).toBe(ny(2026, 3, 7, 0, 0));
  });

  it('knows other exchanges’ own hours: Tokyo, London, Hong Kong, Frankfurt, Sydney', () => {
    const at = (tz: string, h: number, mi = 0, d = 14) => {
      // find the UNIX second whose wall clock in `tz` on 2026-01-<d> is h:mi
      const guess = Date.UTC(2026, 0, d, h, mi) / 1000;
      const off = (t: number) => {
        const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', day: '2-digit' }).formatToParts(new Date(t * 1000));
        const g = (k: string) => Number(p.find((x) => x.type === k)!.value);
        return (g('day') - d) * 86400 + g('hour') * 3600 + g('minute') * 60 - (h * 3600 + mi * 60);
      };
      return guess - off(guess);
    };
    expect(isTradingTime('tse', at('Asia/Tokyo', 9, 0))).toBe(true);
    expect(isTradingTime('tse', at('Asia/Tokyo', 8, 59))).toBe(false);
    expect(isTradingTime('lse', at('Europe/London', 8, 0))).toBe(true);
    expect(isTradingTime('lse', at('Europe/London', 16, 30))).toBe(false);
    expect(isTradingTime('hkex', at('Asia/Hong_Kong', 9, 30))).toBe(true);
    expect(isTradingTime('cet', at('Europe/Berlin', 9, 0))).toBe(true);
    expect(isTradingTime('asx', at('Australia/Sydney', 10, 0))).toBe(true);
    expect(isTradingTime('asx', at('Australia/Sydney', 9, 59))).toBe(false);
    // the same instant is a different local time everywhere: 09:00 in Tokyo is the middle of the night in London
    expect(isTradingTime('lse', at('Asia/Tokyo', 9, 0))).toBe(false);
  });

  it('counts bars per day from the exchange’s own session length', () => {
    expect(barsPerDay('us', '1h')).toBeCloseTo((7 * 5) / 7, 6); // 6.5 h = six full bars and a half one, 5 trading days of 7
    expect(barsPerDay('us', '5m')).toBeCloseTo((78 * 5) / 7, 6);
    expect(barsPerDay('us', '1d')).toBe(1);
    expect(marketPhase('us', ny(2026, 1, 15, 12, 0) * 1000)).toBe('open');
    expect(marketPhase('us', ny(2026, 1, 15, 18, 0) * 1000)).toBe('closed');
  });
});
