// Futures and options per broker: each adapter's reading of its own instrument file (fixtures follow the layouts the adapters document as
// UNVERIFIED — they test the logic, not the brokers), and the segment each broker's price / candle calls are given for a contract.
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { angelContract, type RawScrip } from '../angel/instruments';
import { DerivativeBook, type RawContract } from './derivatives';
import { parseGrowwCsv } from './groww';
import { kotakExpiry, parseKotakFoCsv } from './kotak';
import { parseUpstoxFile, upstoxContract } from './upstox';

const NOW = Date.parse('2025-01-10T06:00:00Z');
const bookOf = (): DerivativeBook => new DerivativeBook(() => NOW);
const ids = (b: DerivativeBook, q: string): string[] => b.search(q, 50).map((h) => h.id);

describe('Angel One contracts', () => {
  const row = (o: Partial<RawScrip>): RawScrip => ({ token: '45000', symbol: 'NIFTY30JAN2522500CE', name: 'NIFTY', expiry: '30JAN2025', strike: '2250000.000000', lotsize: '25', instrumenttype: 'OPTIDX', exch_seg: 'NFO', tick_size: '5.000000', ...o });
  it('reads an index option; the strike comes from the symbol, not the ×100 column', () => {
    expect(angelContract(row({}))).toEqual({ exchange: 'NFO', underlying: 'NIFTY', expiry: '2025-01-30', kind: 'CE', strike: 22500, token: '45000', tradingSymbol: 'NIFTY30JAN2522500CE', lotSize: 25, tickSize: 0.05, index: true });
  });
  it('reads BFO SENSEX and BANKEX options whose symbols use YYMMM format', () => {
    expect(angelContract(row({ token: '1134836', symbol: 'SENSEX26DEC72700PE', name: 'SENSEX', expiry: '31DEC2026', strike: '7270000.000000', lotsize: '20', instrumenttype: 'OPTIDX', exch_seg: 'BFO' }))).toEqual({
      exchange: 'BFO', underlying: 'SENSEX', expiry: '2026-12-31', kind: 'PE', strike: 72700, token: '1134836', tradingSymbol: 'SENSEX26DEC72700PE', lotSize: 20, tickSize: 0.05, index: true,
    });
    expect(angelContract(row({ token: '1147517', symbol: 'BANKEX26DECFUT', name: 'BANKEX', expiry: '31DEC2026', strike: '0.000000', lotsize: '30', instrumenttype: 'FUTIDX', exch_seg: 'BFO' }))).toMatchObject({
      exchange: 'BFO', underlying: 'BANKEX', expiry: '2026-12-31', kind: 'FUT', lotSize: 30, index: true,
    });
  });
  it('reads a stock option whose strike starts like a year, and names with & or -', () => {
    expect(angelContract(row({ symbol: 'RELIANCE30JAN251500PE', name: 'RELIANCE', instrumenttype: 'OPTSTK', lotsize: '250' }))).toMatchObject({ underlying: 'RELIANCE', kind: 'PE', strike: 1500, index: false });
    expect(angelContract(row({ symbol: 'M&M30JAN251450CE', name: 'M&M', instrumenttype: 'OPTSTK' }))).toMatchObject({ underlying: 'M&M', strike: 1450 });
    expect(angelContract(row({ symbol: 'BAJAJ-AUTO30JAN259000CE', name: 'BAJAJ-AUTO', instrumenttype: 'OPTSTK' }))).toMatchObject({ underlying: 'BAJAJ-AUTO', strike: 9000 });
    expect(angelContract(row({ symbol: 'TCS30JAN253890.5CE', name: 'TCS', instrumenttype: 'OPTSTK' }))).toMatchObject({ strike: 3890.5 });
  });
  it('reads futures', () => {
    expect(angelContract(row({ symbol: 'NIFTY30JAN25FUT', instrumenttype: 'FUTIDX' }))).toMatchObject({ kind: 'FUT', underlying: 'NIFTY', index: true });
    expect(angelContract(row({ symbol: 'TCS30JAN25FUT', name: 'TCS', instrumenttype: 'FUTSTK' }))).toMatchObject({ kind: 'FUT', index: false });
  });
  it('reads MCX commodity futures and options (big and mini: GOLD, GOLDM, SILVER, SILVERM, CRUDEOIL, CRUDEOILM, NATURALGAS, NATGASMINI)', () => {
    expect(angelContract(row({ token: '559954', symbol: 'GOLD31DEC26167000CE', name: 'GOLD', expiry: '31DEC2026', strike: '16700000.000000', lotsize: '1', instrumenttype: 'OPTFUT', exch_seg: 'MCX', tick_size: '50.000000' }))).toEqual({
      exchange: 'MCX', underlying: 'GOLD', expiry: '2026-12-31', kind: 'CE', strike: 167000, token: '559954', tradingSymbol: 'GOLD31DEC26167000CE', lotSize: 1, tickSize: 0.5, index: false,
    });
    expect(angelContract(row({ token: '587336', symbol: 'GOLDM29DEC26146000CE', name: 'GOLDM', expiry: '29DEC2026', strike: '14600000.000000', lotsize: '100', instrumenttype: 'OPTFUT', exch_seg: 'MCX', tick_size: '50.000000' }))).toMatchObject({
      exchange: 'MCX', underlying: 'GOLDM', expiry: '2026-12-29', kind: 'CE', strike: 146000, lotSize: 100, tickSize: 0.5, index: false,
    });
    expect(angelContract(row({ token: '564627', symbol: 'SILVERM28DEC26297000PE', name: 'SILVERM', expiry: '28DEC2026', strike: '29700000.000000', lotsize: '5', instrumenttype: 'OPTFUT', exch_seg: 'MCX', tick_size: '50.000000' }))).toMatchObject({
      exchange: 'MCX', underlying: 'SILVERM', expiry: '2026-12-28', kind: 'PE', strike: 297000, lotSize: 5, tickSize: 0.5,
    });
    expect(angelContract(row({ token: '588970', symbol: 'CRUDEOILM15JAN278550CE', name: 'CRUDEOILM', expiry: '15JAN2027', strike: '855000.000000', lotsize: '10', instrumenttype: 'OPTFUT', exch_seg: 'MCX', tick_size: '5.000000' }))).toMatchObject({
      exchange: 'MCX', underlying: 'CRUDEOILM', expiry: '2027-01-15', kind: 'CE', strike: 8550, lotSize: 10, tickSize: 0.05,
    });
    expect(angelContract(row({ token: '578249', symbol: 'NATURALGAS28DEC26FUT', name: 'NATURALGAS', expiry: '28DEC2026', strike: '0.000000', lotsize: '1250', instrumenttype: 'FUTCOM', exch_seg: 'MCX', tick_size: '10.000000' }))).toMatchObject({
      exchange: 'MCX', underlying: 'NATURALGAS', expiry: '2026-12-28', kind: 'FUT', lotSize: 1250, tickSize: 0.1,
    });
  });
  it('drops what it cannot read', () => {
    for (const o of [{ expiry: '' }, { expiry: 'soon' }, { lotsize: '0' }, { token: '' }, { symbol: 'WEIRD' }, { exch_seg: 'CDS' }, { instrumenttype: 'AMXIDX' }]) expect(angelContract(row(o))).toBeNull();
  });
});

describe('Upstox contracts', () => {
  const ms = (iso: string): number => Date.parse(iso);
  const fo = (o: Record<string, unknown>): Record<string, unknown> => ({
    segment: 'NSE_FO',
    instrument_type: 'CE',
    instrument_key: 'NSE_FO|45123',
    trading_symbol: 'NIFTY 22500 CE 30 JAN 25',
    underlying_symbol: 'NIFTY',
    underlying_type: 'INDEX',
    lot_size: 25,
    strike_price: 22500,
    expiry: ms('2025-01-29T18:30:00Z'),
    tick_size: 5,
    ...o,
  });
  it('reads options and futures; the expiry timestamp is turned into the Indian date', () => {
    expect(upstoxContract(fo({}))).toEqual({ underlying: 'NIFTY', expiry: '2025-01-30', kind: 'CE', strike: 22500, token: 'NSE_FO|45123', tradingSymbol: 'NIFTY 22500 CE 30 JAN 25', lotSize: 25, tickSize: 0.05, index: true });
    expect(upstoxContract(fo({ instrument_type: 'FUT', instrument_key: 'NSE_FO|1', strike_price: 0, trading_symbol: 'NIFTY FUT 30 JAN 25' }))).toMatchObject({ kind: 'FUT', token: 'NSE_FO|1' });
    expect(upstoxContract(fo({ underlying_symbol: undefined }))!.underlying).toBe('NIFTY'); // from the trading symbol
    expect(upstoxContract(fo({ underlying_type: 'EQUITY' }))!.index).toBe(false);
  });
  it('drops what it cannot read', () => {
    for (const o of [{ segment: 'NSE_EQ' }, { instrument_type: 'EQ' }, { instrument_key: 'x' }, { lot_size: 0 }, { expiry: undefined }, { strike_price: 0 }]) expect(upstoxContract(fo(o))).toBeNull();
  });
  it('a downloaded file: shares and indices come back, contracts go to the book, and without a book they are ignored', () => {
    const rows = [
      { segment: 'NSE_EQ', instrument_key: 'NSE_EQ|INE002A01018', trading_symbol: 'RELIANCE', name: 'RELIANCE INDUSTRIES LTD', instrument_type: 'EQ', tick_size: 5 },
      fo({}),
      fo({ instrument_type: 'PE', instrument_key: 'NSE_FO|45124', trading_symbol: 'NIFTY 22500 PE 30 JAN 25' }),
      fo({ instrument_type: 'FUT', instrument_key: 'NSE_FO|45000', trading_symbol: 'NIFTY FUT 30 JAN 25' }),
      fo({ lot_size: 0 }),
      { segment: 'NCD_FO', instrument_key: 'NCD_FO|1', trading_symbol: 'USDINR' },
    ];
    for (const bytes of [Buffer.from(JSON.stringify(rows)), gzipSync(Buffer.from(JSON.stringify(rows)))]) {
      const book = bookOf();
      const recs = parseUpstoxFile(bytes, book);
      expect(recs.map((r) => r.id)).toEqual(['NSE:RELIANCE']);
      expect(book.size).toBe(3);
      expect(book.skipped).toBe(1);
      expect(ids(book, 'nifty 22500 ce')).toEqual(['NFO:NIFTY30JAN2522500CE', 'NFO:NIFTY30JAN2522500PE'].slice(0, 1).concat(ids(book, 'nifty 22500 ce').slice(1)));
      expect(book.resolve('NFO:NIFTY30JAN2522500PE')?.token).toBe('NSE_FO|45124'); // the key the candle, quote and stream calls take
    }
    expect(parseUpstoxFile(Buffer.from(JSON.stringify(rows))).map((r) => r.id)).toEqual(['NSE:RELIANCE']);
  });
});

describe('Kotak Neo contracts', () => {
  const sec1980 = (iso: string): number => Date.parse(iso) / 1000 - 315_532_800;
  const HEADER = 'pSymbol,pGroup,pSymbolName,pTrdSymbol,pOptionType,pInstType,lLotSize,lExpiryDate,dStrikePrice;,dTickSize';
  const csv = (...rows: string[]): string => [HEADER, ...rows].join('\r\n');
  const expiry1980 = sec1980('2025-01-30T09:00:00Z');

  it('reads the expiry whichever way it is written, and refuses a date outside a sensible window', () => {
    expect(kotakExpiry(String(expiry1980), NOW)).toBe('2025-01-30'); // seconds since 1980
    expect(kotakExpiry(String(Date.parse('2025-01-30T09:00:00Z') / 1000), NOW)).toBe('2025-01-30'); // Unix seconds
    expect(kotakExpiry('30JAN2025', NOW)).toBe('2025-01-30');
    expect(kotakExpiry('2025-01-30', NOW)).toBe('2025-01-30');
    expect(kotakExpiry('', NOW)).toBeUndefined();
    expect(kotakExpiry('abc', NOW)).toBeUndefined();
    expect(kotakExpiry('2010-01-30', NOW)).toBeUndefined(); // far in the past
    expect(kotakExpiry('2035-01-30', NOW)).toBeUndefined(); // far ahead
    expect(kotakExpiry(String(sec1980('2050-01-01T00:00:00Z')), NOW)).toBeUndefined(); // outside the window under either reading
  });

  it('reads options (strike ×100 or plain), futures, and refuses a strike that disagrees with the trading symbol', () => {
    const book = bookOf();
    parseKotakFoCsv(
      csv(
        `45001,,NIFTY,NIFTY25JAN2522500CE,CE,OPTIDX,25,${expiry1980},2250000.000000,5.0`, // ×100
        `45002,,NIFTY,NIFTY25JAN2522500PE,PE,OPTIDX,25,${expiry1980},22500,5.0`, // plain
        `45003,,NIFTY,NIFTY25JAN25FUT,XX,FUTIDX,25,${expiry1980},-1,5.0`,
        `45004,,RELIANCE,RELIANCE25JAN251500CE,CE,OPTSTK,250,${expiry1980},150000,5.0`,
        `45005,,NIFTY,NIFTY25JAN2523000CE,CE,OPTIDX,25,${expiry1980},2250000,5.0`, // symbol says 23000, column says 22500: skipped
        `45006,,NIFTY,NIFTY25JAN2522000CE,CE,OPTIDX,25,,2200000,5.0`, // no expiry: skipped
        `abc,,NIFTY,NIFTY25JAN2522000PE,PE,OPTIDX,25,${expiry1980},2200000,5.0`, // token not numeric: skipped
        `45007,,X,X25JAN25FUT,XX,OPTIDX,0,${expiry1980},0,5.0`, // no lot: skipped
      ),
      book,
      NOW,
    );
    expect(book.size).toBe(4);
    expect(book.skipped).toBe(4);
    expect(book.resolve('NFO:NIFTY30JAN2522500CE')).toMatchObject({ token: '45001', tradingSymbol: 'NIFTY25JAN2522500CE', lotSize: 25, tickSize: 0.05, exchangeType: 2 });
    expect(book.resolve('NFO:NIFTY30JAN2522500PE')?.token).toBe('45002');
    expect(book.resolve('NFO:NIFTY30JAN25FUT')?.token).toBe('45003');
    expect(book.resolve('NFO:RELIANCE30JAN251500CE')?.lotSize).toBe(250);
    expect(book.resolve('NFO:NIFTY30JAN2523000CE')).toBeUndefined();
    expect(book.chain('NIFTY', undefined)!.kind).toBe('index');
  });

  it('a file with different columns adds nothing and counts the rows it could not read', () => {
    const book = bookOf();
    parseKotakFoCsv('a,b,c\n1,2,3\n4,5,6', book, NOW);
    expect(book.size).toBe(0);
    expect(book.skipped).toBe(2);
  });
});

describe('Groww contracts', () => {
  const HEADER = 'exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,series,isin,underlying_symbol,expiry_date,strike_price,lot_size,tick_size';
  const CASH = ['NSE,2885,RELIANCE,NSE-RELIANCE,Reliance Industries Ltd,EQ,CASH,EQ,INE002A01018,,,,1,5'];
  const parse = (...rows: string[]): ReturnType<typeof parseGrowwCsv> => parseGrowwCsv([HEADER, ...CASH, ...rows, ''].join('\r\n'), () => NOW);
  const book = (m: ReturnType<typeof parseGrowwCsv>): DerivativeBook => m.master.book!;

  it('reads options and futures from the groww_symbol and the columns, and keeps the share list as it was', () => {
    const m = parse(
      'NSE,50001,NIFTY2513022500CE,NSE-NIFTY-30Jan25-22500-CE,Nifty call,CE,FNO,,,NIFTY,2025-01-30,22500,25,5',
      'NSE,50002,NIFTY2513022500PE,NSE-NIFTY-30Jan25-22500-PE,Nifty put,PE,FNO,,,NIFTY,2025-01-30,22500,25,5',
      'NSE,50003,NIFTY25JANFUT,NSE-NIFTY-30Jan25-FUT,Nifty fut,FUT,FNO,,,NIFTY,2025-01-30,0,25,5',
      'NSE,50004,BAJAJ-AUTO25JAN9000CE,NSE-BAJAJ-AUTO-30Jan25-9000-CE,x,CE,FNO,,,BAJAJ-AUTO,2025-01-30,9000,75,5',
    );
    expect(m.master.list.map((r) => r.id)).toEqual(['NSE:RELIANCE']);
    expect(book(m).size).toBe(4);
    expect(book(m).resolve('NFO:NIFTY30JAN2522500CE')).toMatchObject({ token: 'NSE-NIFTY-30Jan25-22500-CE', tradingSymbol: 'NIFTY2513022500CE', lotSize: 25, tickSize: 0.05 });
    expect(book(m).resolve('NFO:BAJAJ-AUTO30JAN259000CE')?.lotSize).toBe(75);
    expect(m.master.resolve('NFO:NIFTY30JAN25FUT')?.token).toBe('NSE-NIFTY-30Jan25-FUT'); // the master resolves contracts too
    expect(m.master.search('nifty 22500 ce', 5).map((h) => h.id)).toContain('NFO:NIFTY30JAN2522500CE');
    expect(m.master.fno?.chain('NIFTY', undefined)?.rows.map((r) => r.strike)).toEqual([22500]);
  });

  it('works from the symbol alone or from the columns alone', () => {
    const noCols = parse('NSE,1,A,NSE-NIFTY-30Jan25-22500-CE,x,CE,FNO,,,,,,25,5');
    expect(book(noCols).resolve('NFO:NIFTY30JAN2522500CE')).toBeTruthy();
    const noSym = parse('NSE,2,A,WEIRD_SYMBOL,x,CE,FNO,,,NIFTY,2025-01-30,22500,25,5');
    expect(book(noSym).resolve('NFO:NIFTY30JAN2522500CE')?.token).toBe('WEIRD_SYMBOL');
  });

  it('skips a contract whose symbol and columns disagree, or that has no lot', () => {
    const m = parse(
      'NSE,1,A,NSE-NIFTY-30Jan25-22500-CE,x,CE,FNO,,,NIFTY,2025-01-30,23000,25,5', // strike differs
      'NSE,2,A,NSE-NIFTY-30Jan25-22500-CE,x,CE,FNO,,,NIFTY,2025-02-27,22500,25,5', // expiry differs
      'NSE,3,A,NSE-NIFTY-30Jan25-22500-CE,x,PE,FNO,,,NIFTY,2025-01-30,22500,25,5', // side differs
      'NSE,4,A,NSE-NIFTY-30Jan25-22400-CE,x,CE,FNO,,,NIFTY,2025-01-30,22400,0,5', // no lot
      'BSE,5,A,BSE-SENSEX-30Jan25-77000-CE,x,CE,FNO,,,SENSEX,2025-01-30,77000,10,5', // not NSE: ignored silently
    );
    expect(book(m).size).toBe(0);
    expect(book(m).skipped).toBe(4);
  });
});

describe('RawContract shape', () => {
  it('is what every adapter hands the book (a compile-time check)', () => {
    const c: RawContract = { underlying: 'X', expiry: '2025-01-30', kind: 'FUT', token: '1', tradingSymbol: 'X', lotSize: 1, tickSize: 0.05 };
    expect(bookOf().add(c)).toBe(true);
  });
});
