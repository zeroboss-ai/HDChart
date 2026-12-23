// US and world markets: exchange hours (with daylight saving), the built-in symbol list, and the rules that turn an HD Chart symbol id
// ("US:AAPL", "LSE:SHEL", "TSE:7203", "XETRA:DAX") into the symbol Yahoo Finance's free delayed feed understands.
//
// Shared by the hub (server/) and the app (src/) so both sides agree on which bar a timestamp belongs to and on what a symbol is.
// Pure functions, no imports, runs in the browser and in Node (uses the built-in Intl time-zone database).
//
// HONEST LIMITS — read before trusting it:
//   * The symbol list below was written from memory and has NEVER been checked against Yahoo from here (the build sandbox cannot reach it).
//     A name that has changed or a ticker that is wrong simply gives "Yahoo Finance has no data for this symbol" — never a made-up price.
//     Any ticker not in the list can still be opened by typing it (US:XYZ, LSE:VOD, VOD.L, 7203.T) and is checked with Yahoo at that moment.
//   * Exchange HOLIDAYS are not modelled (no reliable free calendar): on a holiday the feed is silent and the status badge says so.
//   * Lunch breaks (Tokyo, Hong Kong, Shanghai, Shenzhen, Taipei has none) are not modelled: the session is treated as one block from open to
//     close, so hourly / 4-hour bars of those markets may not line up with the exchange's own hours around the break.
//   * Pre-market and after-hours trading are not shown (regular session only).

// ------------------------------------------------------------------------------------------------ time zones

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    fmtCache.set(tz, f);
  }
  return f;
}

const offsetCache = new Map<string, number>();

/** Seconds the zone is ahead of UTC at the instant `tSec` (negative west of Greenwich). Daylight saving is handled by the Intl database. */
export function tzOffsetSec(tz: string, tSec: number): number {
  const q = Math.floor(tSec / 900); // every real zone changes its offset on a quarter-hour boundary
  const key = `${tz}|${q}`;
  let v = offsetCache.get(key);
  if (v === undefined) {
    const p: Record<string, number> = {};
    for (const x of zoneFormat(tz).formatToParts(new Date(q * 900_000))) if (x.type !== 'literal') p[x.type] = Number(x.value);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second) / 1000;
    v = Math.round(wall - q * 900);
    if (offsetCache.size > 20_000) offsetCache.clear();
    offsetCache.set(key, v);
  }
  return v;
}

const DAY = 86400;

/** UNIX seconds of 00:00 local time on the local calendar day `localDay` (days since 1970-01-01 of the LOCAL date). */
export function zonedDayStart(tz: string, localDay: number): number {
  const wall = localDay * DAY; // that local midnight read as if it were UTC
  const guess = wall - tzOffsetSec(tz, wall);
  return wall - tzOffsetSec(tz, guess);
}

export interface ZoneParts {
  /** local calendar day, days since 1970-01-01 */
  day: number;
  /** UNIX seconds of the local midnight that starts this day */
  dayStart: number;
  /** seconds since that local midnight */
  offset: number;
  /** 0 = Sunday … 6 = Saturday (the zone's own calendar) */
  dow: number;
}

export function zoneParts(tz: string, tSec: number): ZoneParts {
  const day = Math.floor((tSec + tzOffsetSec(tz, tSec)) / DAY);
  const dayStart = zonedDayStart(tz, day);
  return { day, dayStart, offset: tSec - dayStart, dow: (((day + 4) % 7) + 7) % 7 };
}

/** Monday 00:00 local time of the week containing `tSec`. */
export function zonedWeekStart(tz: string, tSec: number): number {
  const p = zoneParts(tz, tSec);
  return zonedDayStart(tz, p.day - ((p.dow + 6) % 7));
}

// ------------------------------------------------------------------------------------------------ sessions

export interface SessionSpec {
  label: string;
  /** IANA zone of the exchange */
  tz: string;
  /** regular session, seconds after local midnight, Monday–Friday */
  open: number;
  close: number;
}

const hm = (h: number, m = 0): number => h * 3600 + m * 60;

/** Regular trading hours of the exchanges this app knows (recalled, not verified; no lunch breaks, no holidays). */
export const WORLD_SESSIONS = {
  us: { label: 'US', tz: 'America/New_York', open: hm(9, 30), close: hm(16) },
  tsx: { label: 'Toronto', tz: 'America/Toronto', open: hm(9, 30), close: hm(16) },
  b3: { label: 'São Paulo', tz: 'America/Sao_Paulo', open: hm(10), close: hm(17, 55) },
  lse: { label: 'London', tz: 'Europe/London', open: hm(8), close: hm(16, 30) },
  cet: { label: 'Europe (CET)', tz: 'Europe/Berlin', open: hm(9), close: hm(17, 30) },
  tse: { label: 'Tokyo', tz: 'Asia/Tokyo', open: hm(9), close: hm(15, 30) },
  hkex: { label: 'Hong Kong', tz: 'Asia/Hong_Kong', open: hm(9, 30), close: hm(16) },
  china: { label: 'China', tz: 'Asia/Shanghai', open: hm(9, 30), close: hm(15) },
  krx: { label: 'Seoul', tz: 'Asia/Seoul', open: hm(9), close: hm(15, 30) },
  twse: { label: 'Taipei', tz: 'Asia/Taipei', open: hm(9), close: hm(13, 30) },
  sgx: { label: 'Singapore', tz: 'Asia/Singapore', open: hm(9), close: hm(17) },
  asx: { label: 'Sydney', tz: 'Australia/Sydney', open: hm(10), close: hm(16) },
} as const satisfies Record<string, SessionSpec>;

export type WorldSessionId = keyof typeof WORLD_SESSIONS;

export function isWorldSession(s: string): s is WorldSessionId {
  return Object.prototype.hasOwnProperty.call(WORLD_SESSIONS, s);
}

/** Is the exchange in its regular session at `tSec` (Mon–Fri between open and close + `graceSec`)? */
export function isSessionOpen(id: WorldSessionId, tSec: number, graceSec = 0): boolean {
  const s = WORLD_SESSIONS[id];
  const p = zoneParts(s.tz, tSec);
  return p.dow >= 1 && p.dow <= 5 && p.offset >= s.open && p.offset < s.close + graceSec;
}

// ------------------------------------------------------------------------------------------------ exchanges

export interface ExchangeSpec {
  name: string;
  session: WorldSessionId;
  /** appended to the ticker to make the Yahoo symbol ("" for US) */
  suffix: string;
  currency: string;
  /** smallest price step shown (formatting only) */
  tick: number;
  /** tickers are numbers (Tokyo 7203, Hong Kong 0700, …) */
  numeric?: boolean;
  /** only indices are listed, and free typing is not offered */
  indicesOnly?: boolean;
}

export const MARKET_EXCHANGES = {
  US: { name: 'US — NYSE · Nasdaq', session: 'us', suffix: '', currency: 'USD', tick: 0.01 },
  TSX: { name: 'Toronto (TSX)', session: 'tsx', suffix: '.TO', currency: 'CAD', tick: 0.01 },
  B3: { name: 'São Paulo (B3)', session: 'b3', suffix: '.SA', currency: 'BRL', tick: 0.01 },
  LSE: { name: 'London (LSE)', session: 'lse', suffix: '.L', currency: 'GBX', tick: 0.01 }, // quoted in pence
  XETRA: { name: 'Frankfurt (Xetra)', session: 'cet', suffix: '.DE', currency: 'EUR', tick: 0.01 },
  EPA: { name: 'Paris (Euronext)', session: 'cet', suffix: '.PA', currency: 'EUR', tick: 0.01 },
  AMS: { name: 'Amsterdam (Euronext)', session: 'cet', suffix: '.AS', currency: 'EUR', tick: 0.01 },
  SWX: { name: 'Zurich (SIX)', session: 'cet', suffix: '.SW', currency: 'CHF', tick: 0.01 },
  BME: { name: 'Madrid (BME)', session: 'cet', suffix: '.MC', currency: 'EUR', tick: 0.01 },
  MIL: { name: 'Milan (Borsa Italiana)', session: 'cet', suffix: '.MI', currency: 'EUR', tick: 0.01 },
  STO: { name: 'Stockholm (Nasdaq Nordic)', session: 'cet', suffix: '.ST', currency: 'SEK', tick: 0.01 },
  EU: { name: 'Europe-wide indices', session: 'cet', suffix: '', currency: 'EUR', tick: 0.01, indicesOnly: true },
  TSE: { name: 'Tokyo (TSE)', session: 'tse', suffix: '.T', currency: 'JPY', tick: 0.1, numeric: true },
  HKEX: { name: 'Hong Kong (HKEX)', session: 'hkex', suffix: '.HK', currency: 'HKD', tick: 0.01, numeric: true },
  SSE: { name: 'Shanghai (SSE)', session: 'china', suffix: '.SS', currency: 'CNY', tick: 0.01, numeric: true },
  SZSE: { name: 'Shenzhen (SZSE)', session: 'china', suffix: '.SZ', currency: 'CNY', tick: 0.01, numeric: true },
  KRX: { name: 'Seoul (KRX)', session: 'krx', suffix: '.KS', currency: 'KRW', tick: 1, numeric: true },
  TWSE: { name: 'Taipei (TWSE)', session: 'twse', suffix: '.TW', currency: 'TWD', tick: 0.05, numeric: true },
  SGX: { name: 'Singapore (SGX)', session: 'sgx', suffix: '.SI', currency: 'SGD', tick: 0.01 },
  NSEIX: { name: 'NSE IX (GIFT City)', session: 'sgx', suffix: '', currency: 'USD', tick: 0.5, indicesOnly: true },
  ASX: { name: 'Sydney (ASX)', session: 'asx', suffix: '.AX', currency: 'AUD', tick: 0.01 },
} as const satisfies Record<string, ExchangeSpec>;

export type MarketCode = keyof typeof MARKET_EXCHANGES;

export function isMarketCode(s: string): s is MarketCode {
  return Object.prototype.hasOwnProperty.call(MARKET_EXCHANGES, s);
}

/** the exchange code of a symbol id ("LSE:SHEL" → "LSE"), or null when the id does not belong to a US/world exchange */
export function marketCodeOfId(id: string): MarketCode | null {
  const p = id.split(':')[0]?.toUpperCase() ?? '';
  return isMarketCode(p) ? p : null;
}

/** US/world symbol ids (they all come from the free delayed feed) */
export function isMarketId(id: string): boolean {
  return marketCodeOfId(id) !== null;
}

/** which market group a symbol id belongs to */
export type MarketGroup = 'in' | 'fx' | 'us' | 'world';
export function groupOfId(id: string): MarketGroup {
  if (id.toUpperCase().startsWith('FX:')) return 'fx';
  const m = marketCodeOfId(id);
  if (!m) return 'in';
  return m === 'US' ? 'us' : 'world';
}

/** ids that never need a broker login: forex and every US/world symbol (the free delayed feed serves them whatever else is connected) */
export function isPublicOnlyId(id: string): boolean {
  return groupOfId(id) !== 'in';
}

// ------------------------------------------------------------------------------------------------ the symbol list

export interface MarketSymbol {
  /** "US:AAPL" */
  id: string;
  ex: MarketCode;
  ticker: string;
  name: string;
  kind: 'stock' | 'index' | 'future';
  /** the Yahoo Finance symbol ("AAPL", "^GSPC", "7203.T", "GC=F") */
  y: string;
  /** optional session override (23-hour commodity/index futures trade fx24x5, not cash-equity hours) */
  session?: 'fx24x5';
  /** typed in by the user, not in the built-in list: it is checked with Yahoo only when it is opened */
  custom?: true;
}

// [exchange, ticker, name, Yahoo symbol, extra search words]
type IndexRow = [MarketCode, string, string, string, string?];
const INDICES: IndexRow[] = [
  ['US', 'SPX', 'S&P 500', '^GSPC', 'SP500 GSPC'],
  ['US', 'DJI', 'Dow Jones Industrial Average', '^DJI', 'DOW30 DOWJONES'],
  ['US', 'IXIC', 'Nasdaq Composite', '^IXIC', 'NASDAQ'],
  ['US', 'NDX', 'Nasdaq-100', '^NDX', 'NASDAQ100'],
  ['US', 'RUT', 'Russell 2000', '^RUT', 'SMALLCAP'],
  ['US', 'VIX', 'CBOE Volatility Index', '^VIX', 'FEAR'],
  ['US', 'NYA', 'NYSE Composite', '^NYA'],
  ['US', 'SOX', 'PHLX Semiconductor Index', '^SOX', 'CHIPS'],
  ['TSX', 'GSPTSE', 'S&P/TSX Composite (Canada)', '^GSPTSE', 'TSX CANADA'],
  ['B3', 'IBOV', 'Ibovespa (Brazil)', '^BVSP', 'BVSP BRAZIL'],
  ['LSE', 'UKX', 'FTSE 100 (UK)', '^FTSE', 'FTSE100 UK'],
  ['LSE', 'FTMC', 'FTSE 250 (UK)', '^FTMC', 'FTSE250'],
  ['XETRA', 'DAX', 'DAX 40 (Germany)', '^GDAXI', 'GDAXI GERMANY'],
  ['XETRA', 'MDAX', 'MDAX (Germany)', '^MDAXI'],
  ['XETRA', 'TECDAX', 'TecDAX (Germany)', '^TECDAX'],
  ['EPA', 'CAC40', 'CAC 40 (France)', '^FCHI', 'FCHI FRANCE'],
  ['AMS', 'AEX', 'AEX (Netherlands)', '^AEX', 'NETHERLANDS'],
  ['SWX', 'SMI', 'Swiss Market Index', '^SSMI', 'SWITZERLAND'],
  ['BME', 'IBEX35', 'IBEX 35 (Spain)', '^IBEX', 'SPAIN'],
  ['MIL', 'FTMIB', 'FTSE MIB (Italy)', 'FTSEMIB.MI', 'ITALY'],
  ['STO', 'OMXS30', 'OMX Stockholm 30', '^OMX', 'SWEDEN'],
  ['EU', 'SX5E', 'Euro Stoxx 50', '^STOXX50E', 'STOXX50 EUROPE EUROZONE'],
  ['EU', 'SXXP', 'STOXX Europe 600', '^STOXX', 'STOXX600 EUROPE'],
  ['TSE', 'N225', 'Nikkei 225 (Japan)', '^N225', 'NIKKEI JAPAN'],
  ['TSE', 'TOPIX', 'TOPIX (Japan)', '^TOPX', 'JAPAN'],
  ['HKEX', 'HSI', 'Hang Seng Index (Hong Kong)', '^HSI', 'HANGSENG'],
  ['SSE', 'SSEC', 'Shanghai Composite (China)', '000001.SS', 'CHINA SHANGHAI'],
  ['SSE', 'CSI300', 'CSI 300 (China)', '000300.SS', 'CHINA'],
  ['SZSE', 'SZCOMP', 'Shenzhen Component (China)', '399001.SZ', 'CHINA SHENZHEN'],
  ['KRX', 'KOSPI', 'KOSPI (South Korea)', '^KS11', 'KOREA'],
  ['KRX', 'KOSDAQ', 'KOSDAQ (South Korea)', '^KQ11', 'KOREA'],
  ['TWSE', 'TWII', 'TAIEX (Taiwan)', '^TWII', 'TAIWAN'],
  ['SGX', 'STI', 'Straits Times Index (Singapore)', '^STI', 'SINGAPORE'],
  ['ASX', 'XJO', 'S&P/ASX 200 (Australia)', '^AXJO', 'ASX200 AUSTRALIA'],
  ['ASX', 'XAO', 'All Ordinaries (Australia)', '^AORD', 'AUSTRALIA'],
];

// Global commodity & equity index futures on Yahoo Finance (trade ~23 h/day Sun–Fri, mapped to fx24x5).
const FUTURES: IndexRow[] = [
  ['NSEIX', 'GIFTNIFTY', 'GIFT Nifty 50 Futures (NSE IX)', 'NSEIX:NIFTY1!', 'GIFT NIFTY NIFTY50 NSEIX'],
  ['US', 'GOLD', 'Gold Futures (COMEX)', 'GC=F', 'XAU XAUUSD GOLDCOMEX GC=F'],
  ['US', 'SILVER', 'Silver Futures (COMEX)', 'SI=F', 'XAG XAGUSD SILVERCOMEX SI=F'],
  ['US', 'CRUDE', 'WTI Crude Oil Futures', 'CL=F', 'OIL WTI CRUDEOIL CL=F'],
  ['US', 'BRENT', 'Brent Crude Oil Futures', 'BZ=F', 'OIL BRENT BRENTCRUDE BZ=F'],
  ['US', 'NATGAS', 'Natural Gas Futures', 'NG=F', 'GAS NATURALGAS NG=F'],
  ['US', 'COPPER', 'Copper Futures (COMEX)', 'HG=F', 'COPPER HG=F'],
  ['US', 'PLATINUM', 'Spot Platinum (XPT/USD)', 'PL=F', 'XPT XPTUSD PLATINUM PL=F'],
  ['US', 'ES_FUT', 'E-mini S&P 500 Futures', 'ES=F', 'SP500 FUTURES ES=F'],
  ['US', 'NQ_FUT', 'E-mini Nasdaq-100 Futures', 'NQ=F', 'NASDAQ FUTURES NQ=F'],
  ['US', 'YM_FUT', 'E-mini Dow Futures', 'YM=F', 'DOW FUTURES YM=F'],
];

// one line per company: TICKER|Name. Tickers use "-" where a class letter follows (BRK-B, VOLV-B), as Yahoo does.
const STOCKS: Partial<Record<MarketCode, string>> = {
  US: `AAPL|Apple;MSFT|Microsoft;NVDA|NVIDIA;GOOGL|Alphabet (Class A);GOOG|Alphabet (Class C);AMZN|Amazon;META|Meta Platforms;TSLA|Tesla;AVGO|Broadcom;ORCL|Oracle;
ADBE|Adobe;CRM|Salesforce;AMD|Advanced Micro Devices;INTC|Intel;QCOM|Qualcomm;TXN|Texas Instruments;CSCO|Cisco;IBM|IBM;NFLX|Netflix;INTU|Intuit;NOW|ServiceNow;
AMAT|Applied Materials;MU|Micron Technology;LRCX|Lam Research;KLAC|KLA Corporation;ADI|Analog Devices;SNPS|Synopsys;CDNS|Cadence Design Systems;PANW|Palo Alto Networks;
CRWD|CrowdStrike;FTNT|Fortinet;ANET|Arista Networks;MRVL|Marvell Technology;ARM|Arm Holdings;PLTR|Palantir;SHOP|Shopify;UBER|Uber;ABNB|Airbnb;DASH|DoorDash;PYPL|PayPal;
XYZ|Block;COIN|Coinbase;HOOD|Robinhood;SNOW|Snowflake;DDOG|Datadog;NET|Cloudflare;ZS|Zscaler;MDB|MongoDB;TEAM|Atlassian;WDAY|Workday;ADSK|Autodesk;DELL|Dell Technologies;
HPQ|HP Inc;SMCI|Super Micro Computer;ON|ON Semiconductor;NXPI|NXP Semiconductors;MCHP|Microchip Technology;TSM|Taiwan Semiconductor (ADR);ASML|ASML Holding (ADR);SAP|SAP (ADR);
SPOT|Spotify;RBLX|Roblox;TTWO|Take-Two Interactive;DIS|Walt Disney;CMCSA|Comcast;T|AT&T;VZ|Verizon;TMUS|T-Mobile US;CHTR|Charter Communications;
WMT|Walmart;COST|Costco;HD|Home Depot;LOW|Lowe's;TGT|Target;NKE|Nike;SBUX|Starbucks;MCD|McDonald's;KO|Coca-Cola;PEP|PepsiCo;PG|Procter & Gamble;PM|Philip Morris International;
MO|Altria;MDLZ|Mondelez;CL|Colgate-Palmolive;KMB|Kimberly-Clark;EL|Estée Lauder;LULU|lululemon;TJX|TJX Companies;ROST|Ross Stores;BKNG|Booking Holdings;MAR|Marriott;
HLT|Hilton;CMG|Chipotle;YUM|Yum! Brands;ORLY|O'Reilly Automotive;AZO|AutoZone;F|Ford;GM|General Motors;
BRK-B|Berkshire Hathaway (Class B);JPM|JPMorgan Chase;BAC|Bank of America;WFC|Wells Fargo;C|Citigroup;GS|Goldman Sachs;MS|Morgan Stanley;BLK|BlackRock;SCHW|Charles Schwab;
AXP|American Express;V|Visa;MA|Mastercard;SPGI|S&P Global;MCO|Moody's;CME|CME Group;ICE|Intercontinental Exchange;USB|U.S. Bancorp;PNC|PNC Financial;TFC|Truist Financial;
COF|Capital One;MET|MetLife;PRU|Prudential Financial;AIG|AIG;CB|Chubb;PGR|Progressive;BX|Blackstone;KKR|KKR;APO|Apollo Global Management;
LLY|Eli Lilly;UNH|UnitedHealth Group;JNJ|Johnson & Johnson;ABBV|AbbVie;MRK|Merck;PFE|Pfizer;TMO|Thermo Fisher Scientific;ABT|Abbott Laboratories;DHR|Danaher;AMGN|Amgen;
GILD|Gilead Sciences;ISRG|Intuitive Surgical;VRTX|Vertex Pharmaceuticals;REGN|Regeneron;BMY|Bristol-Myers Squibb;MDT|Medtronic;SYK|Stryker;CVS|CVS Health;CI|Cigna;
ELV|Elevance Health;HCA|HCA Healthcare;ZTS|Zoetis;BSX|Boston Scientific;MRNA|Moderna;NVO|Novo Nordisk (ADR);
XOM|Exxon Mobil;CVX|Chevron;COP|ConocoPhillips;SLB|SLB (Schlumberger);EOG|EOG Resources;OXY|Occidental Petroleum;PSX|Phillips 66;MPC|Marathon Petroleum;VLO|Valero Energy;
GE|GE Aerospace;GEV|GE Vernova;RTX|RTX;LMT|Lockheed Martin;NOC|Northrop Grumman;BA|Boeing;CAT|Caterpillar;DE|Deere & Company;HON|Honeywell;UPS|United Parcel Service;
FDX|FedEx;UNP|Union Pacific;CSX|CSX;NSC|Norfolk Southern;MMM|3M;ETN|Eaton;EMR|Emerson Electric;ITW|Illinois Tool Works;WM|Waste Management;LIN|Linde;APD|Air Products;
SHW|Sherwin-Williams;ECL|Ecolab;FCX|Freeport-McMoRan;NEM|Newmont;NUE|Nucor;DD|DuPont;DOW|Dow Inc;
NEE|NextEra Energy;DUK|Duke Energy;SO|Southern Company;D|Dominion Energy;AEP|American Electric Power;AMT|American Tower;PLD|Prologis;EQIX|Equinix;CCI|Crown Castle;
SPG|Simon Property Group;O|Realty Income;PSA|Public Storage;
BABA|Alibaba (ADR);PDD|PDD Holdings;JD|JD.com (ADR);BIDU|Baidu (ADR);NIO|NIO;LI|Li Auto;XPEV|XPeng;TME|Tencent Music;NTES|NetEase (ADR);MELI|MercadoLibre;NU|Nu Holdings;
INFY|Infosys (ADR);WIT|Wipro (ADR);HDB|HDFC Bank (ADR);IBN|ICICI Bank (ADR);RDY|Dr. Reddy's Laboratories (ADR);MMYT|MakeMyTrip;
RIVN|Rivian;LCID|Lucid Group;SOFI|SoFi Technologies;AFRM|Affirm;GME|GameStop;AMC|AMC Entertainment;SNAP|Snap;PINS|Pinterest;RDDT|Reddit;DKNG|DraftKings;CVNA|Carvana;
APP|AppLovin;IONQ|IonQ;MSTR|Strategy (MicroStrategy);RKLB|Rocket Lab;
SPY|SPDR S&P 500 ETF;QQQ|Invesco QQQ (Nasdaq-100) ETF;DIA|SPDR Dow Jones Industrial Average ETF;IWM|iShares Russell 2000 ETF;VTI|Vanguard Total Stock Market ETF;
VOO|Vanguard S&P 500 ETF;IVV|iShares Core S&P 500 ETF;EEM|iShares MSCI Emerging Markets ETF;EFA|iShares MSCI EAFE ETF;INDA|iShares MSCI India ETF;
FXI|iShares China Large-Cap ETF;EWJ|iShares MSCI Japan ETF;XLF|Financial Select Sector SPDR;XLK|Technology Select Sector SPDR;XLE|Energy Select Sector SPDR;
XLV|Health Care Select Sector SPDR;XLY|Consumer Discretionary Select Sector SPDR;XLP|Consumer Staples Select Sector SPDR;XLI|Industrial Select Sector SPDR;
XLU|Utilities Select Sector SPDR;XLB|Materials Select Sector SPDR;SMH|VanEck Semiconductor ETF;ARKK|ARK Innovation ETF;GLD|SPDR Gold Shares;SLV|iShares Silver Trust;
USO|United States Oil Fund;TLT|iShares 20+ Year Treasury Bond ETF;HYG|iShares High Yield Corporate Bond ETF;TQQQ|ProShares UltraPro QQQ;IBIT|iShares Bitcoin Trust ETF;
ETHA|iShares Ethereum Trust ETF`,
  TSX: 'RY|Royal Bank of Canada;TD|Toronto-Dominion Bank;SHOP|Shopify;ENB|Enbridge;CNQ|Canadian Natural Resources;BNS|Bank of Nova Scotia;CP|Canadian Pacific Kansas City;CNR|Canadian National Railway;BMO|Bank of Montreal;ATD|Alimentation Couche-Tard;SU|Suncor Energy;TRP|TC Energy;MFC|Manulife Financial;CM|CIBC;NTR|Nutrien;BN|Brookfield Corporation',
  B3: 'PETR4|Petrobras (PN);VALE3|Vale;ITUB4|Itaú Unibanco (PN);BBDC4|Bradesco (PN);B3SA3|B3;ABEV3|Ambev;WEGE3|WEG;BBAS3|Banco do Brasil;RENT3|Localiza;SUZB3|Suzano',
  LSE: 'SHEL|Shell;AZN|AstraZeneca;HSBA|HSBC Holdings;ULVR|Unilever;BP|BP;GSK|GSK;DGE|Diageo;RIO|Rio Tinto;BATS|British American Tobacco;LSEG|London Stock Exchange Group;REL|RELX;NG|National Grid;BARC|Barclays;LLOY|Lloyds Banking Group;VOD|Vodafone;GLEN|Glencore;AAL|Anglo American;TSCO|Tesco;BA|BAE Systems;RR|Rolls-Royce;PRU|Prudential;STAN|Standard Chartered;NWG|NatWest Group;CPG|Compass Group;LGEN|Legal & General;IMB|Imperial Brands',
  XETRA: 'SAP|SAP;SIE|Siemens;ALV|Allianz;DTE|Deutsche Telekom;MBG|Mercedes-Benz Group;BMW|BMW;VOW3|Volkswagen (pref);BAS|BASF;BAYN|Bayer;ADS|Adidas;DBK|Deutsche Bank;IFX|Infineon;MUV2|Munich Re;DHL|DHL Group;RHM|Rheinmetall;EOAN|E.ON;HEN3|Henkel (pref);MRK|Merck KGaA;P911|Porsche AG;ENR|Siemens Energy;SHL|Siemens Healthineers',
  EPA: 'MC|LVMH;OR|L\'Oréal;TTE|TotalEnergies;SAN|Sanofi;AIR|Airbus;RMS|Hermès;SU|Schneider Electric;AI|Air Liquide;BNP|BNP Paribas;CS|AXA;KER|Kering;DG|Vinci;SAF|Safran;EL|EssilorLuxottica;GLE|Société Générale;CAP|Capgemini;STMPA|STMicroelectronics;ORA|Orange;RI|Pernod Ricard',
  AMS: 'ASML|ASML Holding;INGA|ING Groep;PHIA|Philips;AD|Ahold Delhaize;PRX|Prosus;HEIA|Heineken;ADYEN|Adyen;WKL|Wolters Kluwer',
  SWX: 'NESN|Nestlé;ROG|Roche;NOVN|Novartis;UBSG|UBS Group;ZURN|Zurich Insurance;ABBN|ABB;CFR|Richemont;SREN|Swiss Re;LONN|Lonza;GIVN|Givaudan',
  BME: 'SAN|Banco Santander;BBVA|BBVA;ITX|Inditex;IBE|Iberdrola;TEF|Telefónica;REP|Repsol;AMS|Amadeus IT;CABK|CaixaBank',
  MIL: 'ENI|Eni;ISP|Intesa Sanpaolo;UCG|UniCredit;ENEL|Enel;RACE|Ferrari;STLAM|Stellantis;G|Assicurazioni Generali',
  STO: 'VOLV-B|Volvo (B);ERIC-B|Ericsson (B);ATCO-A|Atlas Copco (A);INVE-B|Investor (B);SEB-A|SEB (A);HM-B|H&M (B);ASSA-B|Assa Abloy (B)',
  TSE: '7203|Toyota Motor;6758|Sony Group;9984|SoftBank Group;8306|Mitsubishi UFJ Financial;6861|Keyence;9432|NTT;6501|Hitachi;7974|Nintendo;8035|Tokyo Electron;9983|Fast Retailing;6098|Recruit Holdings;4063|Shin-Etsu Chemical;7267|Honda Motor;8058|Mitsubishi Corporation;8316|Sumitomo Mitsui Financial;6367|Daikin Industries;4502|Takeda Pharmaceutical;6902|Denso;7741|HOYA;6954|Fanuc',
  HKEX: '0700|Tencent Holdings;9988|Alibaba Group;3690|Meituan;1299|AIA Group;0941|China Mobile;0005|HSBC Holdings;1810|Xiaomi;2318|Ping An Insurance;0388|Hong Kong Exchanges and Clearing;1398|ICBC;0939|China Construction Bank;9618|JD.com;9999|NetEase;1211|BYD Company;0883|CNOOC;0857|PetroChina;2020|ANTA Sports',
  SSE: '600519|Kweichow Moutai;601318|Ping An Insurance;600036|China Merchants Bank;601398|ICBC;601288|Agricultural Bank of China;600900|China Yangtze Power;601857|PetroChina;600276|Jiangsu Hengrui Medicine',
  SZSE: '000858|Wuliangye Yibin;300750|CATL;000333|Midea Group;002594|BYD Company;000001|Ping An Bank;002415|Hikvision',
  KRX: '005930|Samsung Electronics;000660|SK Hynix;373220|LG Energy Solution;207940|Samsung Biologics;005380|Hyundai Motor;035420|Naver;051910|LG Chem;005490|POSCO Holdings;035720|Kakao;000270|Kia;105560|KB Financial Group;055550|Shinhan Financial Group',
  TWSE: '2330|TSMC;2317|Hon Hai (Foxconn);2454|MediaTek;2308|Delta Electronics;2881|Fubon Financial;2412|Chunghwa Telecom;2882|Cathay Financial;2303|UMC',
  SGX: 'D05|DBS Group;O39|OCBC Bank;U11|UOB;Z74|Singtel;C6L|Singapore Airlines;S68|Singapore Exchange',
  ASX: 'BHP|BHP Group;CBA|Commonwealth Bank;CSL|CSL;NAB|National Australia Bank;WBC|Westpac;ANZ|ANZ Group;WES|Wesfarmers;MQG|Macquarie Group;FMG|Fortescue;WDS|Woodside Energy;TLS|Telstra;RIO|Rio Tinto;GMG|Goodman Group;WOW|Woolworths;COL|Coles Group',
};

const exchangeOrder = Object.keys(MARKET_EXCHANGES) as MarketCode[];

function yahooOf(ex: MarketCode, ticker: string): string {
  return `${ticker}${MARKET_EXCHANGES[ex].suffix}`;
}

function build(): { list: MarketSymbol[]; byId: Map<string, MarketSymbol>; words: Map<string, string> } {
  const list: MarketSymbol[] = [];
  const byId = new Map<string, MarketSymbol>();
  const words = new Map<string, string>();
  const add = (m: MarketSymbol, extra?: string): void => {
    if (byId.has(m.id)) return; // first entry wins
    byId.set(m.id, m);
    list.push(m);
    words.set(m.id, `${m.ticker} ${m.name} ${m.y} ${extra ?? ''}`.toUpperCase());
  };
  for (const [ex, ticker, name, y, extra] of INDICES) add({ id: `${ex}:${ticker}`, ex, ticker, name, kind: 'index', y }, extra);
  for (const [ex, ticker, name, y, extra] of FUTURES) add({ id: `${ex}:${ticker}`, ex, ticker, name, kind: 'future', y, session: 'fx24x5' }, extra);
  for (const ex of exchangeOrder) {
    const raw = STOCKS[ex];
    if (!raw) continue;
    for (const item of raw.split(';')) {
      const bar = item.indexOf('|');
      if (bar < 1) continue;
      const ticker = item.slice(0, bar).trim();
      const name = item.slice(bar + 1).trim();
      if (ticker && name) add({ id: `${ex}:${ticker}`, ex, ticker, name, kind: 'stock', y: yahooOf(ex, ticker) });
    }
  }
  return { list, byId, words };
}

const BUILT = build();

/** the whole built-in list (indices first, then stocks by exchange) */
export const MARKET_SYMBOLS: readonly MarketSymbol[] = BUILT.list;

// ------------------------------------------------------------------------------------------------ typed-in symbols

/** Tickers are upper-case, "." becomes "-" (BRK.B → BRK-B), Hong Kong numbers are padded to four digits (700 → 0700). Null = not a plausible ticker. */
export function normalizeTicker(ex: MarketCode, raw: string): string | null {
  const spec: ExchangeSpec = MARKET_EXCHANGES[ex];
  let t = raw.trim().toUpperCase().replace(/\./g, '-');
  if (!t || t.length > 12) return null;
  if (ex === 'HKEX' && /^\d{1,5}$/.test(t)) t = t.padStart(4, '0');
  if (spec.numeric) return /^[0-9][0-9A-Z]{2,5}$/.test(t) ? t : null;
  return /^[A-Z0-9]{1,8}(-[A-Z0-9]{1,3})?$/.test(t) ? t : null;
}

/** The record for an id: from the built-in list, or — for a plausible ticker of a known exchange — a "custom" one that Yahoo will confirm or refuse. */
export function marketSymbol(id: string): MarketSymbol | undefined {
  const hit = BUILT.byId.get(id.toUpperCase());
  if (hit) return hit;
  const colon = id.indexOf(':');
  if (colon < 1) return undefined;
  const ex = id.slice(0, colon).toUpperCase();
  if (!isMarketCode(ex) || (MARKET_EXCHANGES[ex] as ExchangeSpec).indicesOnly) return undefined;
  const ticker = normalizeTicker(ex, id.slice(colon + 1));
  if (!ticker) return undefined;
  const canon = `${ex}:${ticker}`;
  return BUILT.byId.get(canon) ?? { id: canon, ex, ticker, name: ticker, kind: 'stock', y: yahooOf(ex, ticker), custom: true };
}

/** The Yahoo symbol of an id, or undefined when it is not a US/world id. */
export function yahooSymbolOfMarketId(id: string): string | undefined {
  return marketSymbol(id)?.y;
}

// ------------------------------------------------------------------------------------------------ search

const SUFFIX_TO_EXCHANGE: Array<[string, MarketCode]> = (Object.keys(MARKET_EXCHANGES) as MarketCode[])
  .filter((c) => MARKET_EXCHANGES[c].suffix)
  .map((c) => [MARKET_EXCHANGES[c].suffix, c]);

/** "VOD.L" / "7203.T" / "0700.HK" (Yahoo style) → the HD Chart record; undefined when the suffix is not one we know */
function fromYahooStyle(q: string): MarketSymbol | undefined {
  const dot = q.lastIndexOf('.');
  if (dot < 1) return undefined;
  const suffix = q.slice(dot).toUpperCase();
  const hit = SUFFIX_TO_EXCHANGE.find(([s]) => s === suffix);
  if (!hit) return undefined;
  const ticker = normalizeTicker(hit[1], q.slice(0, dot));
  return ticker ? marketSymbol(`${hit[1]}:${ticker}`) : undefined;
}

export type MarketScope = 'us' | 'world' | 'all';

/**
 * Search the built-in list. Rank: exact ticker, ticker prefix, name prefix, anything else that contains the text (also the Yahoo symbol, so
 * "^GSPC" and "7203.T" work). "LSE:VOD" restricts to one exchange. A plausible ticker that is not in the list is offered as a typed-in
 * symbol (US for the US scope; Yahoo-style "VOD.L" or "LSE:VOD" for the world scope), flagged `custom`.
 */
export function searchMarkets(q: string, scope: MarketScope = 'all', limit = 30): MarketSymbol[] {
  let query = q.trim().toUpperCase();
  if (!query || query.length > 40) return [];
  let only: MarketCode | undefined;
  const colon = query.indexOf(':');
  if (colon > 0) {
    const ex = query.slice(0, colon);
    if (!isMarketCode(ex)) return [];
    only = ex;
    query = query.slice(colon + 1);
    if (!query) return [];
  }
  const inScope = (m: MarketSymbol): boolean => (only ? m.ex === only : scope === 'all' || (scope === 'us') === (m.ex === 'US'));
  const alt = query.replace(/\./g, '-'); // "BRK.B" is listed as BRK-B
  const scored: Array<{ m: MarketSymbol; rank: number }> = [];
  for (const m of BUILT.list) {
    if (!inScope(m)) continue;
    const words = BUILT.words.get(m.id) ?? '';
    let rank: number;
    if (m.ticker === query || m.ticker === alt || m.y.toUpperCase() === query) rank = 0;
    else if (m.ticker.startsWith(query) || m.ticker.startsWith(alt)) rank = 1;
    else if (m.name.toUpperCase().startsWith(query)) rank = 2;
    else if (words.includes(query) || words.includes(alt)) rank = 3;
    else continue;
    scored.push({ m, rank });
  }
  const exIdx = (c: MarketCode): number => exchangeOrder.indexOf(c);
  const kindRank = (k: MarketSymbol['kind']): number => (k === 'stock' ? 1 : 0);
  scored.sort((a, b) => a.rank - b.rank || kindRank(a.m.kind) - kindRank(b.m.kind) || exIdx(a.m.ex) - exIdx(b.m.ex) || a.m.ticker.length - b.m.ticker.length || (a.m.ticker < b.m.ticker ? -1 : 1));
  const out = scored.slice(0, limit).map((s) => s.m);

  // a ticker that is not in the list: offer it (it is checked with Yahoo when opened)
  const have = (id: string): boolean => out.some((m) => m.id === id);
  const typed = (m: MarketSymbol | undefined): void => {
    if (m && m.custom && !have(m.id) && inScope(m) && out.length < limit) out.push(m);
  };
  if (only) typed(marketSymbol(`${only}:${query}`));
  else {
    if (scope !== 'world') typed(marketSymbol(`US:${query}`));
    if (scope !== 'us') typed(fromYahooStyle(query));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ suggestions (empty search box)

export const FEATURED: Record<'us' | 'world', string[]> = {
  us: ['US:SPX', 'US:NDX', 'US:DJI', 'US:GOLD', 'US:SILVER', 'US:CRUDE', 'US:BRENT', 'US:NATGAS', 'US:COPPER', 'US:PLATINUM', 'US:RUT', 'US:VIX', 'US:AAPL', 'US:MSFT', 'US:NVDA', 'US:GOOGL', 'US:AMZN', 'US:META', 'US:TSLA', 'US:SPY', 'US:QQQ'],
  world: ['NSEIX:GIFTNIFTY', 'LSE:UKX', 'XETRA:DAX', 'EPA:CAC40', 'EU:SX5E', 'TSE:N225', 'HKEX:HSI', 'SSE:SSEC', 'KRX:KOSPI', 'ASX:XJO', 'TSX:GSPTSE', 'TWSE:TWII', 'TSE:7203', 'HKEX:0700', 'LSE:SHEL', 'XETRA:SAP', 'TWSE:2330'],
};
