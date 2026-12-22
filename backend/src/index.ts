
/**
 * MSH - 股權分散表大股東籌碼分析 API
 * Cloudflare Workers Backend
 */

import { bigHolderColumns, bigHolderRatio, megaHolderRatio, ratioChange, round2, summarizeWeek, TOTAL_BRACKET } from "./holder-groups";
import type { BigHolderSqlRow, BracketLike } from "./holder-groups";

export interface Env {
  DB: D1Database;
  CACHE?: KVNamespace;
  FINMIND_TOKEN?: string;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Expose-Headers": "X-Cache",
  "Content-Type": "application/json; charset=utf-8",
};

// ─── Cache TTLs ──────────────────────────────────────────────────────────────
// 股權分散表每週更新一次、股價每日收盤後更新一次；兩者寫入時都會主動清除快取
// （invalidateHolderCaches / prices:latest），排程再預熱，所以 TTL 可以放長。
const HOLDER_CACHE_TTL = 7 * 86400;   // big-holder-changes / top-changes
const PRICES_CACHE_TTL = 12 * 3600;   // /api/prices
const LISTED_CODES_TTL = 7 * 86400;   // ISIN 上市/上櫃代碼表

// 快取 key 前綴。大股東口徑（holder-groups.ts）改變時必須升版，避免讀到舊口徑的內容。
// 升版後舊 key 不再被讀取，會依各自的 TTL 自然過期。
const CACHE_PREFIX = {
  bigHolderChanges: "bigholderchanges:v4:",
  topChanges: "topchanges:v4:",
  stockDetail: "stockdetail:v2:",
} as const;

// 清除所有依賴股權分散表或股價的彙總快取（新資料寫入後呼叫）
async function invalidateHolderCaches(env: Env): Promise<number> {
  if (!env.CACHE) return 0;
  let n = 0;
  for (const prefix of [CACHE_PREFIX.bigHolderChanges, CACHE_PREFIX.topChanges]) {
    let cursor: string | undefined;
    for (;;) {
      const page = await env.CACHE.list({ prefix, cursor });
      await Promise.all(page.keys.map(k => env.CACHE!.delete(k.name)));
      n += page.keys.length;
      if (page.list_complete) break;
      cursor = (page as { cursor?: string }).cursor;
      if (!cursor) break;
    }
  }
  return n;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: CORS_HEADERS,
  });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

// ─── TWSE / TPEX Price Fetcher (免費 OpenAPI，無需 Token) ────────────────────

const TWSE_PRICE_API = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
const TPEX_PRICE_API = "https://www.tpex.org.tw/openapi/v1/exchangeReport/DAILY_CLOSE_QUOTES";

interface PriceInfo {
  close: number;
  change: number;
  change_pct: number;
}

async function fetchTwsePrices(): Promise<Map<string, PriceInfo>> {
  const result = new Map<string, PriceInfo>();
  try {
    const res = await fetch(TWSE_PRICE_API, {
      headers: { "User-Agent": "MSH-API/2.0", "Cache-Control": "no-cache" },
      cf: { cacheTtl: 0, cacheEverything: false },
    });
    if (!res.ok) return result;
    const data = await res.json() as Array<{
      Code: string; ClosingPrice: string; Change: string;
    }>;
    for (const row of data) {
      const close = parseFloat(row.ClosingPrice?.replace(/,/g, "") || "0");
      const change = parseFloat(row.Change?.replace(/[+,]/g, "") || "0");
      const prev = close - change;
      const change_pct = prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0;
      if (close > 0 && row.Code) {
        result.set(row.Code.trim(), { close, change: Math.round(change * 100) / 100, change_pct });
      }
    }
  } catch (e) {
    console.error("fetchTwsePrices error:", e);
  }
  return result;
}

// 上櫃收盤價：櫃買中心 OpenAPI 一次取得全部上櫃股（取代逐檔 Yahoo 請求，
// 原作法 500 檔 × 1 請求會超過 Workers 子請求上限而全數失敗）。
// codes 有給時只回傳指定代碼；不給則回傳全部。
async function fetchTpexPrices(codes?: string[]): Promise<Map<string, PriceInfo>> {
  const result = new Map<string, PriceInfo>();
  const want = codes && codes.length ? new Set(codes) : null;
  try {
    const res = await fetch(TPEX_PRICE_API, {
      headers: { "User-Agent": "MSH-API/2.0", "Cache-Control": "no-cache" },
      cf: { cacheTtl: 0, cacheEverything: false },
    });
    if (!res.ok) return result;
    const data = await res.json() as Array<{ SecuritiesCompanyCode?: string; Close?: string; Change?: string }>;
    if (!Array.isArray(data)) return result;
    for (const row of data) {
      const code = (row.SecuritiesCompanyCode || "").trim();
      if (!code || (want && !want.has(code))) continue;
      const close = parseFloat((row.Close || "").replace(/,/g, ""));
      if (!(close > 0)) continue; // "---" 等無成交
      let change = parseFloat((row.Change || "0").replace(/[+,\s]/g, ""));
      if (!Number.isFinite(change)) change = 0;
      const prev = close - change;
      const change_pct = prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0;
      result.set(code, { close, change: Math.round(change * 100) / 100, change_pct });
    }
  } catch (e) {
    console.error("fetchTpexPrices error:", e);
  }
  return result;
}
// ─── Official Listed-Securities Master (used to filter out delisted stocks) ─
// Source: TWSE ISIN lookup (covers both TWSE strMode=2 and TPEx strMode=4).
// Cached in KV for 24h; fails open (returns empty set) so a fetch failure never
// wipes out the whole list.
// Per-market listed-code sets. null for a side means "we have no trustworthy
// list for this market right now" — callers must treat that as fail-open
// (don't filter that market) rather than treating an empty/partial live
// fetch as if it were an authoritative "nothing is listed" answer.
interface ListedCodesResult { twse: Set<string> | null; tpex: Set<string> | null }

// 同一個 isolate 內的記憶體快取，避免每個請求都讀 KV
let listedCodesMemo: { until: number; value: ListedCodesResult } | null = null;
const LISTED_CODES_MEMO_MS = 3600 * 1000;      // 兩邊都有資料：記 1 小時
const LISTED_CODES_FAIL_MEMO_MS = 10 * 60 * 1000; // 有一邊抓不到：10 分鐘內不再重試，避免每個請求都卡在 ISIN

// 讀取順序：記憶體 → KV → 即時抓 ISIN（僅在 KV 沒有時）。
// refresh=true（每日排程用）時強制即時抓並更新 KV；抓取結果異常時保留舊快取。
async function getListedCodesSet(env: Env, opts: { refresh?: boolean } = {}): Promise<ListedCodesResult> {
  const MIN_SANE_COUNT = 500; // 正常上市約1000+檔、上櫃約800+檔，過低視為該次抓取失敗（例如 timeout）
  const CACHE_KEYS = { twse: "listedcodes:twse:v2", tpex: "listedcodes:tpex:v2" } as const;
  const refresh = !!opts.refresh;

  if (!refresh && listedCodesMemo && Date.now() < listedCodesMemo.until) {
    return listedCodesMemo.value;
  }

  const fetchIsinMode = async (mode: number): Promise<string[]> => {
    const out: string[] = [];
    // 逾時涵蓋「連線 + 下載內容」；isin.twse.com.tw 內容數 MB 且常很慢，
    // 原本只在拿到標頭前計時，下載本體可拖到數分鐘。
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), refresh ? 60000 : 20000);
    try {
      const res = await fetch(`https://isin.twse.com.tw/isin/C_public.jsp?strMode=${mode}`, { signal: ctrl.signal });
      if (!res.ok) return out;
      const buf = await res.arrayBuffer();
      const html = new TextDecoder("big5").decode(buf);
      const re = /<td bgcolor=#(?:FAFAD2|D5FFD5)>(\d{4,6}[A-Za-z]{0,2})　/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null) out.push(m[1]);
    } catch (e) {
      console.error(`getListedCodesSet fetch error (mode=${mode}):`, e);
    } finally {
      clearTimeout(timer);
    }
    return out;
  };

  const readCache = async (market: "twse" | "tpex"): Promise<Set<string> | null> => {
    if (!env.CACHE) return null;
    const cached = await env.CACHE.get(CACHE_KEYS[market]);
    if (!cached) return null;
    try { return new Set(JSON.parse(cached) as string[]); } catch (_e) { return null; }
  };

  // 各市場獨立處理：某一邊抓取失敗不影響另一邊，也不會覆蓋該邊既有的快取。
  const resolveSide = async (mode: number, market: "twse" | "tpex"): Promise<Set<string> | null> => {
    if (!refresh) {
      const cached = await readCache(market);
      if (cached) return cached;
    }
    const liveCodes = await fetchIsinMode(mode);
    if (liveCodes.length >= MIN_SANE_COUNT) {
      if (env.CACHE) await env.CACHE.put(CACHE_KEYS[market], JSON.stringify(liveCodes), { expirationTtl: LISTED_CODES_TTL });
      return new Set(liveCodes);
    }
    console.error(`getListedCodesSet: suspicious count for ${market}=${liveCodes.length}, falling back to cache`);
    // 沒有可信資料：回傳 null 代表此市場不過濾（fail open），而不是把整個市場濾掉。
    return refresh ? await readCache(market) : null;
  };

  const [twse, tpex] = await Promise.all([
    resolveSide(2, "twse"),
    resolveSide(4, "tpex"),
  ]);
  const value = { twse, tpex };
  listedCodesMemo = { until: Date.now() + (twse && tpex ? LISTED_CODES_MEMO_MS : LISTED_CODES_FAIL_MEMO_MS), value };
  return value;
}

// ─── FinMind Technical Indicators (Daily Volume / KD / MACD) ───────────────
// Docs: https://finmindtrade.com/analysis/#/data/api  (dataset=TaiwanStockPrice)

interface KlineRow { date: string; open: number; high: number; low: number; close: number; volume: number }

const FINMIND_API = "https://api.finmindtrade.com/api/v4/data";

async function fetchFinMindKline(code: string, token: string, startDate: string): Promise<KlineRow[]> {
  const url = `${FINMIND_API}?dataset=TaiwanStockPrice&data_id=${code}&start_date=${startDate}&token=${encodeURIComponent(token)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "MSH-API/3.0" },
    cf: { cacheTtl: 0, cacheEverything: false },
  });
  if (!res.ok) throw new Error(`FinMind HTTP ${res.status}`);
  const json = await res.json() as {
    status?: number; msg?: string;
    data?: Array<{ date: string; open: number; max: number; min: number; close: number; Trading_Volume: number }>;
  };
  if (json.status !== 200 || !Array.isArray(json.data)) throw new Error(`FinMind error: ${json.msg || "unknown"}`);
  return json.data
    .map(d => ({ date: d.date.replace(/-/g, ""), open: d.open, high: d.max, low: d.min, close: d.close, volume: d.Trading_Volume }))
    .filter(d => d.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function initKlineDb(env: Env): Promise<void> {
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS stock_kline (
        stock_code TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        open REAL, high REAL, low REAL, close REAL, volume INTEGER,
        updated_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (stock_code, trade_date)
      )
    `).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_kline_code_date ON stock_kline(stock_code, trade_date)`).run();
  } catch (e) {
    console.error("initKlineDb error:", e);
  }
}

// KD (Stochastic Oscillator), classic 9,3,3 with K0=D0=50
function calcKD(rows: KlineRow[], period = 9): Array<{ k: number; d: number }> {
  const out: Array<{ k: number; d: number }> = [];
  let prevK = 50, prevD = 50;
  for (let i = 0; i < rows.length; i++) {
    const win = rows.slice(Math.max(0, i - period + 1), i + 1);
    const highN = Math.max(...win.map(w => w.high));
    const lowN = Math.min(...win.map(w => w.low));
    const rsv = highN > lowN ? ((rows[i].close - lowN) / (highN - lowN)) * 100 : 50;
    const k = (prevK * 2 + rsv) / 3;
    const d = (prevD * 2 + k) / 3;
    out.push({ k, d });
    prevK = k; prevD = d;
  }
  return out;
}

function calcEMA(values: number[], period: number): number[] {
  const alpha = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    const v = i === 0 ? values[0] : prev + alpha * (values[i] - prev);
    out.push(v);
    prev = v;
  }
  return out;
}

// MACD (12, 26, 9); histogram uses Taiwan convention (DIF-DEA)*2
function calcMACD(rows: KlineRow[]): Array<{ dif: number; dea: number; hist: number }> {
  const closes = rows.map(r => r.close);
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const dif = closes.map((_, i) => ema12[i] - ema26[i]);
  const dea = calcEMA(dif, 9);
  return dif.map((v, i) => ({ dif: v, dea: dea[i], hist: (v - dea[i]) * 2 }));
}

async function initDb(env: Env): Promise<void> {
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS screener_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snapshot_date TEXT NOT NULL,
        market TEXT NOT NULL,
        stock_code TEXT NOT NULL,
        stock_name TEXT,
        industry TEXT,
        score REAL,
        total_change REAL,
        latest_ratio REAL,
        latest_change REAL,
        close_price REAL,
        change_pct REAL,
        score_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now'))
      )
    `).run();
    await env.DB.prepare(`
      CREATE INDEX IF NOT EXISTS idx_screener_date ON screener_snapshots(snapshot_date)
    `).run();
  } catch(e) {
    console.error("initDb error:", e);
  }
}

// ─── handleBigHolderChanges ──────────────────────────────────────────────────
async function handleBigHolderChanges(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const market = url.searchParams.get("market") || "all";
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "100"), 5000);
  const sort = url.searchParams.get("sort") || "total_change";
  const weeks = Math.min(parseInt(url.searchParams.get("weeks") || "6"), 12);
  const includePrice = url.searchParams.get("include_price") === "1";
  const industryFilter = url.searchParams.get("industry") || "";
  const etfOnly = url.searchParams.get("etf_only") === "1"; const debug = url.searchParams.get("debug") === "1"; const t0 = Date.now(); const timings: Record<string, number> = {};

  const cacheKey = `${CACHE_PREFIX.bigHolderChanges}${market}:${limit}:${sort}:${weeks}:${includePrice ? "p" : "np"}:${industryFilter}:${etfOnly ? "etf" : ""}:${debug ? "dbg" : ""}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });

  try {
const datesResult = await env.DB.prepare(`SELECT DISTINCT date FROM holder_distribution ORDER BY date DESC LIMIT ${weeks + 1}`).all(); // 06/05 當週資料已於重新上傳後修正，恢復納入計算
    const allDates = (datesResult.results || []).map((r: Record<string, unknown>) => r.date as string).sort();
    if (allDates.length < 2) return jsonResponse({ meta: { market, weeks: allDates.length, dates: allDates }, data: [] });

    const weekDates = allDates.slice(-(weeks));
    const prevDate = allDates.length > weeks ? allDates[allDates.length - weeks - 1] : allDates[0];
    const allNeeded = [...new Set([prevDate, ...weekDates])];
    const datesList = allNeeded.map(d => `'${d}'`).join(",");

    // ETF detection: starts with 0
    let etfFilter = "";
    if (etfOnly) {
      etfFilter = "AND (hd.stock_code LIKE '0%')";
    } else if (market !== "etf") {
      etfFilter = "AND (hd.stock_code NOT LIKE '0%')";
    }

    let marketFilter = "";
    if (market === "twse") {
      marketFilter = `AND (si.market = 'twse' OR (COALESCE(si.market, '') = '' AND hd.stock_code NOT LIKE '0%' AND CAST(hd.stock_code AS INTEGER) BETWEEN 1000 AND 9999))`;
    } else if (market === "tpex") {
      marketFilter = `AND (si.market = 'tpex' OR (COALESCE(si.market, '') = '' AND (CAST(hd.stock_code AS INTEGER) >= 4000 OR hd.stock_code GLOB '[4-9][0-9][0-9][0-9]')))`;
    } else if (market === "etf") {
      marketFilter = "";
      etfFilter = "AND hd.stock_code LIKE '0%'";
    }

    const indFilter = industryFilter ? `AND si.industry = '${industryFilter.replace(/'/g, "''")}'` : "";

    const sql = `
      SELECT hd.stock_code, si.stock_name, si.market, si.industry, hd.date,
        ${bigHolderColumns("hd")}
      FROM holder_distribution hd
      LEFT JOIN stock_info si ON hd.stock_code = si.stock_code
      WHERE hd.date IN (${datesList})
      ${marketFilter} ${etfFilter} ${indFilter}
      GROUP BY hd.stock_code, hd.date
      ORDER BY hd.stock_code, hd.date ASC
    `;

    const rawResult = await env.DB.prepare(sql).all();
    const rawRows = rawResult.results || []; timings.sql = Date.now() - t0;

    type StockEntry = { stock_code: string; stock_name: string; market: string; industry: string; ratioByDate: Record<string, number | null>; megaByDate: Record<string, number | null>; hasDataByDate: Record<string, boolean>; holdersByDate: Record<string, number>; sharesByDate: Record<string, number> };
    const stockMap = new Map<string, StockEntry>();
    for (const rawRow of rawRows) {
      const row = rawRow as unknown as { stock_code: string; stock_name: string; market: string; industry: string; date: string } & BigHolderSqlRow;
      const code = row.stock_code;
      if (!stockMap.has(code)) stockMap.set(code, { stock_code: code, stock_name: row.stock_name || "", market: row.market || "", industry: row.industry || "", ratioByDate: {}, megaByDate: {}, hasDataByDate: {}, holdersByDate: {}, sharesByDate: {}});
      const entry = stockMap.get(code) as StockEntry;
      entry.ratioByDate[row.date] = bigHolderRatio(row);
      entry.megaByDate[row.date] = megaHolderRatio(row);
      entry.hasDataByDate[row.date] = !!row.has_data;
      entry.holdersByDate[row.date] = row.total_holders || 0; entry.sharesByDate[row.date] = row.total_shares || 0;
    }

    const latestDate = weekDates[weekDates.length - 1]; const priorWeekDate = weekDates.length >= 2 ? weekDates[weekDates.length - 2] : prevDate;
    const result: Array<{ stock_code: string; stock_name: string; market: string; industry: string; week_changes: Record<string, number | null>; total_change: number; latest_change: number | null; latest_ratio: number | null; latest_change_1000: number | null; latest_ratio_1000: number | null; week_dates: string[]; capital_reduction_suspected: boolean }> = [];

    for (const [, stock] of stockMap) {
      // 最新一週完全沒有資料（未列入或全為 0，例如已下市）才略過；
      // 只缺分級 12～15 的週保留該股，持股比回傳 null。
      if (!stock.hasDataByDate[latestDate]) continue;
      const weekChanges: Record<string, number | null> = {};
      let totalChange = 0;
      for (let i = 0; i < weekDates.length; i++) {
        const d = weekDates[i];
        const change = ratioChange(stock.ratioByDate[d], stock.ratioByDate[i === 0 ? prevDate : weekDates[i - 1]]);
        weekChanges[d] = change;
        if (change !== null) totalChange += change;
      }
      result.push({ stock_code: stock.stock_code, stock_name: stock.stock_name, market: stock.market, industry: stock.industry, week_changes: weekChanges, total_change: round2(totalChange), latest_change: weekChanges[latestDate] ?? null, latest_ratio: stock.ratioByDate[latestDate] ?? null, latest_change_1000: ratioChange(stock.megaByDate[latestDate], stock.megaByDate[priorWeekDate]), latest_ratio_1000: stock.megaByDate[latestDate] ?? null, week_dates: weekDates, capital_reduction_suspected: (((stock.holdersByDate[latestDate] || 0) > 0 && (stock.holdersByDate[latestDate] || 0) < 100) || ((stock.sharesByDate[latestDate] || 0) > 0 && (stock.sharesByDate[priorWeekDate] || 0) > 0 && (stock.sharesByDate[latestDate] || 0) < (stock.sharesByDate[priorWeekDate] || 0) * 0.97)) });
    }

    timings.aggregate = Date.now() - t0; const listedCodes = await getListedCodesSet(env); timings.listedCodes = Date.now() - t0;
    // Filter each row against ITS OWN market's listed-code set, never a
    // combined one — otherwise a fetch failure on one market's ISIN list
    // (e.g. TWSE endpoint timing out) silently zeroes out every stock in
    // that market while the other market keeps working. When a row's
    // market can't be determined, or that market's set is unavailable
    // (fetch + cache both failed), fail open and keep the row rather than
    // dropping it based on incomplete information.
    const filteredResult = result.filter(r => {
      const codeSet = r.market === "twse" ? listedCodes.twse : r.market === "tpex" ? listedCodes.tpex : null;
      if (!codeSet) return true;
      return codeSet.has(r.stock_code);
    });

    if (sort === "latest_change") filteredResult.sort((a, b) => (b.latest_change ?? -Infinity) - (a.latest_change ?? -Infinity) || 0); // 無資料排最後
    else filteredResult.sort((a, b) => b.total_change - a.total_change);
    const topResult = filteredResult.slice(0, limit);

    let priceMap = new Map<string, PriceInfo>();
    if (includePrice) {
      try {
        // Step 1: Load prices from D1 stock_prices table (covers TWSE stocks from scheduled job)
        const priceRows = await env.DB.prepare(
          'SELECT stock_code, close, change, change_pct FROM stock_prices ORDER BY trade_date DESC'
        ).all();
        for (const row of priceRows.results || []) {
          const r = row as { stock_code: string; close: number; change: number; change_pct: number };
          if (r.close > 0 && !priceMap.has(r.stock_code)) priceMap.set(r.stock_code, { close: r.close, change: r.change, change_pct: r.change_pct });
        }
        // 上市與上櫃股價皆由每日排程寫入 stock_prices，這裡不再即時對外抓取。
      } catch (e) { console.error("price fetch error:", e); }
    }
    const finalData = topResult.map(r => ({ ...r, price: priceMap.get(r.stock_code) || null })); timings.price = Date.now() - t0;
    const responseData = { meta: { market, limit, sort, weeks: weekDates.length, week_dates: weekDates, count: finalData.length, generated_at: new Date().toISOString() }, data: finalData, ...(debug ? { _debug: { ...timings, total: Date.now() - t0, cacheEnabled: !!env.CACHE } } : {}) };
    const responseText = JSON.stringify(responseData);
    if (env.CACHE && !debug) await env.CACHE.put(cacheKey, responseText, { expirationTtl: HOLDER_CACHE_TTL });
    return new Response(responseText, { headers: { ...CORS_HEADERS, "X-Cache": "MISS" } });
  } catch (err) {
    console.error("handleBigHolderChanges error:", err);
    return errorResponse("Database query failed", 500);
  }
}

// ─── handleIndustries ────────────────────────────────────────────────────────
async function handleIndustries(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const market = url.searchParams.get("market") || "";
  const cacheKey = `industries:${market}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });
  try {
    const excludeList = ['ETF','ETN','Index','上櫃ETF','上櫃指數股票型基金(ETF)','指數投資證券(ETN)','受益證券','大盤','存託憑證','創新板股票','所有證券','其他'];
    const excludeSQL = excludeList.map(() => "?").join(",");
    let sql: string;
    const params: string[] = [...excludeList];
    if (market === "twse") sql = `SELECT DISTINCT industry FROM stock_info WHERE market = 'twse' AND COALESCE(industry,'') != '' AND industry NOT IN (${excludeSQL}) ORDER BY industry ASC`;
    else if (market === "tpex") sql = `SELECT DISTINCT industry FROM stock_info WHERE market = 'tpex' AND COALESCE(industry,'') != '' AND industry NOT IN (${excludeSQL}) ORDER BY industry ASC`;
    else sql = `SELECT DISTINCT industry FROM stock_info WHERE COALESCE(industry,'') != '' AND industry NOT IN (${excludeSQL}) ORDER BY industry ASC`;
    const result = await env.DB.prepare(sql).bind(...params).all();
    const industries = (result.results || []).map((r: Record<string, unknown>) => r.industry as string).filter(Boolean);
    const responseText = JSON.stringify({ market, industries });
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: 86400 });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) { return errorResponse("Query failed", 500); }
}

// ─── handleConcepts (概念股) ───────────────────────────────────────────────────
async function handleConcepts(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const market = url.searchParams.get("market") || "";
  const cacheKey = `concepts:v1:${market}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });
  try {
    let sql: string;
    const params: string[] = [];
    if (market === "twse" || market === "tpex") {
      sql = `SELECT sc.stock_code, sc.concept FROM stock_concepts sc JOIN stock_info si ON sc.stock_code = si.stock_code WHERE si.market = ? ORDER BY sc.concept ASC`;
      params.push(market);
    } else {
      sql = `SELECT stock_code, concept FROM stock_concepts ORDER BY concept ASC`;
    }
    const result = await env.DB.prepare(sql).bind(...params).all();
    const rows = (result.results || []) as unknown as { stock_code: string; concept: string }[];
    const concepts = Array.from(new Set(rows.map(r => r.concept))).sort();
    const map: Record<string, string[]> = {};
    for (const r of rows) {
      if (!map[r.stock_code]) map[r.stock_code] = [];
      map[r.stock_code].push(r.concept);
    }
    const responseText = JSON.stringify({ market, concepts, map });
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: 3600 });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) { return errorResponse("Query failed", 500); }
}

// ─── handleAdminConceptsUpsert (POST) ─────────────────────────────────────────
// Body: { stock_code: string, concepts: string[] } -- replaces all concept tags for that stock
async function handleAdminConceptsUpsert(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
  try {
    const body = await request.json() as { stock_code: string; concepts: string[] };
    if (!body.stock_code || !Array.isArray(body.concepts)) return errorResponse("stock_code and concepts[] required");
    const code = body.stock_code.trim().toUpperCase();
    if (!/^[0-9A-Z]{3,8}$/.test(code)) return errorResponse("Invalid stock code");
    const concepts = body.concepts.map(c => String(c).trim()).filter(Boolean).slice(0, 20);
    await env.DB.prepare("DELETE FROM stock_concepts WHERE stock_code = ?").bind(code).run();
    if (concepts.length) {
      const stmts = concepts.map(c => env.DB.prepare("INSERT OR REPLACE INTO stock_concepts (stock_code, concept) VALUES (?,?)").bind(code, c));
      await env.DB.batch(stmts);
    }
    if (env.CACHE) {
      const keys = await env.CACHE.list({ prefix: "concepts:v1:" });
      for (const k of keys.keys) await env.CACHE.delete(k.name);
    }
    return jsonResponse({ success: true, stock_code: code, concepts });
  } catch (err) {
    console.error("handleAdminConceptsUpsert error:", err);
    return errorResponse("Upsert failed: " + String(err), 500);
  }
}

// ─── handleAdminConceptsList (GET) ────────────────────────────────────────────
async function handleAdminConceptsList(env: Env): Promise<Response> {
  try {
    const result = await env.DB.prepare("SELECT stock_code, concept FROM stock_concepts ORDER BY stock_code ASC, concept ASC").all();
    const rows = (result.results || []) as unknown as { stock_code: string; concept: string }[];
    const map: Record<string, string[]> = {};
    for (const r of rows) {
      if (!map[r.stock_code]) map[r.stock_code] = [];
      map[r.stock_code].push(r.concept);
    }
    return jsonResponse({ count: Object.keys(map).length, data: map });
  } catch (err) { return errorResponse("Query failed", 500); }
}

// ─── handleStats ──────────────────────────────────────────────────────────────
async function handleStats(env: Env): Promise<Response> {
  try {
    const sql = `SELECT (SELECT COUNT(DISTINCT stock_code) FROM holder_distribution) as total_stocks, (SELECT COUNT(DISTINCT date) FROM holder_distribution) as total_weeks, (SELECT MAX(date) FROM holder_distribution) as latest_date, (SELECT MIN(date) FROM holder_distribution) as earliest_date`;
    const result = await env.DB.prepare(sql).first();
    return jsonResponse({ data: result });
  } catch (err) { return errorResponse("Stats query failed", 500); }
}

// ─── handleDistribution ──────────────────────────────────────────────────────
async function handleDistribution(request: Request, env: Env, stockCode: string): Promise<Response> {
  if (!stockCode || !/^[0-9A-Z]{4,8}$/.test(stockCode)) return errorResponse("Invalid stock code");
  const cacheKey = `dist:${stockCode}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });
  try {
    const sql = `SELECT hd.date, hd.bracket, hd.holders, hd.shares, hd.ratio, si.stock_name FROM holder_distribution hd LEFT JOIN stock_info si ON hd.stock_code = si.stock_code WHERE hd.stock_code = ? AND hd.date IN (SELECT DISTINCT date FROM holder_distribution WHERE stock_code = ? ORDER BY date DESC LIMIT 12) ORDER BY hd.date DESC, hd.bracket ASC`;
    const result = await env.DB.prepare(sql).bind(stockCode, stockCode).all();
    const byDate: Record<string, unknown[]> = {};
    let stockName = "";
    for (const row of result.results || []) {
      const r = row as Record<string, unknown>;
      const d = r.date as string;
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(r);
      if (!stockName && r.stock_name) stockName = r.stock_name as string;
    }
    const weeks = Object.entries(byDate).sort(([a], [b]) => b.localeCompare(a)).map(([date, brackets]) => ({ date, brackets }));
    const responseData = { stock_code: stockCode, stock_name: stockName, weeks_count: weeks.length, data: weeks };
    const responseText = JSON.stringify(responseData);
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: 1800 });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) { return errorResponse("Database query failed", 500); }
}

// ─── handleTopChanges ────────────────────────────────────────────────────────
async function handleTopChanges(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const type = url.searchParams.get("type") || "increase";
  const market = url.searchParams.get("market") || "all";
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "20"), 50);
  const cacheKey = `${CACHE_PREFIX.topChanges}${type}:${market}:${limit}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });
  try {
    const datesResult = await env.DB.prepare(`SELECT DISTINCT date FROM holder_distribution ORDER BY date DESC LIMIT 3`).all();
    const allDates = (datesResult.results || []).map((r: Record<string, unknown>) => r.date as string).sort();
    if (allDates.length < 2) return jsonResponse({ meta: { type, market, limit, count: 0 }, data: [] });
    const latestDate = allDates[allDates.length - 1];
    const prevDate = allDates[allDates.length - 2];
    let marketFilter = "";
    if (market === "twse") marketFilter = `AND (si.market = 'twse' OR (COALESCE(si.market, '') = '' AND hd.stock_code NOT LIKE '0%' AND CAST(hd.stock_code AS INTEGER) BETWEEN 1000 AND 9999))`;
    else if (market === "tpex") marketFilter = `AND (si.market = 'tpex' OR (COALESCE(si.market, '') = '' AND CAST(hd.stock_code AS INTEGER) >= 4000))`;
    else if (market === "etf") marketFilter = "AND hd.stock_code LIKE '0%'";
    else marketFilter = "AND hd.stock_code NOT LIKE '0%'";
    const sql = `SELECT hd.stock_code, si.stock_name, si.market, si.industry, hd.date, ${bigHolderColumns("hd")} FROM holder_distribution hd LEFT JOIN stock_info si ON hd.stock_code = si.stock_code WHERE hd.date IN ('${latestDate}', '${prevDate}') ${marketFilter} GROUP BY hd.stock_code, hd.date ORDER BY hd.stock_code, hd.date ASC`;
    const rawResult = await env.DB.prepare(sql).all();
    const byStock = new Map<string, { info: Record<string, string>; prev: number | null; curr: number | null; latestHolders: number; prevShares: number; currShares: number }>();
    for (const r of rawResult.results || []) {
      const row = r as unknown as { stock_code: string; stock_name: string; market: string; industry: string; date: string } & BigHolderSqlRow;
      if (!byStock.has(row.stock_code)) byStock.set(row.stock_code, { info: { stock_name: row.stock_name || "", market: row.market || "", industry: row.industry || "" }, prev: null, curr: null, latestHolders: 0, prevShares: 0, currShares: 0 });
      const entry = byStock.get(row.stock_code)!;
      if (row.date === prevDate) { entry.prev = bigHolderRatio(row); entry.prevShares = row.total_shares || 0; }
      else if (row.date === latestDate) { entry.curr = bigHolderRatio(row); entry.latestHolders = row.total_holders || 0; entry.currShares = row.total_shares || 0; }
    }
    const changes = [];
    for (const [code, entry] of byStock) {
      const change = ratioChange(entry.curr, entry.prev);
      if (change === null) continue; // 任一週無資料就無法計算週增減，不列入排行
      changes.push({ stock_code: code, ...entry.info, latest_week_change: change, latest_ratio: entry.curr, analysis_date: latestDate , capital_reduction_suspected: ((entry.latestHolders > 0 && entry.latestHolders < 100) || (entry.currShares > 0 && entry.prevShares > 0 && entry.currShares < entry.prevShares * 0.97))});
    }
    if (type === "increase") changes.sort((a, b) => b.latest_week_change - a.latest_week_change);
    else changes.sort((a, b) => a.latest_week_change - b.latest_week_change);
    const topData = changes.slice(0, limit);
    const responseData = { meta: { type, market, limit, count: topData.length }, data: topData };
    const responseText = JSON.stringify(responseData);
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: HOLDER_CACHE_TTL });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) { return errorResponse("Database query failed", 500); }
}

// ─── handleSearch ─────────────────────────────────────────────────────────────
async function handleSearch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") || "";
  if (q.length < 1) return errorResponse("Query too short");
  try {
    const sql = `SELECT stock_code, stock_name, market, industry FROM stock_info WHERE stock_code LIKE ? OR stock_name LIKE ? LIMIT 20`;
    const pattern = `%${q}%`;
    const result = await env.DB.prepare(sql).bind(pattern, pattern).all();
    return jsonResponse({ data: result.results || [] });
  } catch (err) { return errorResponse("Search failed", 500); }
}

// 目前寫入的計分版本：1 = 舊制（>100 張、連增無上限），2 = 新制（>400 張、只看近 6 週）。
// v2 的 total_change 存 6 週累計，v1 是 12 週累計。
// 需與 frontend/src/lib/scoring.ts 的 SCORE_VERSION 一致。
const SCORE_VERSION = 2;

// ─── handleScreenerSnapshot (POST) ──────────────────────────────────────────
async function handleScreenerSnapshot(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
  await initDb(env);
  try {
    const body = await request.json() as {
      snapshot_date: string;
      market: string;
      score_version?: number;
      stocks: Array<{
        stock_code: string; stock_name?: string; industry?: string;
        score: number; total_change: number; latest_ratio: number;
        latest_change: number | null; close_price?: number; change_pct?: number;
      }>;
    };
    if (!body.snapshot_date || !body.stocks?.length) return errorResponse("snapshot_date and stocks required");

    // 舊分頁算出的是舊制分數，不可混入新版本
    if (body.score_version !== SCORE_VERSION) return errorResponse("頁面版本過舊，請重新整理後再儲存", 409);

    // 重存只取代同日期、同市場、同計分版本的快照，不動其他版本的資料。
    // 刪除與寫入放在同一個 batch（D1 交易），寫入失敗時不會遺失原有快照。
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare("DELETE FROM screener_snapshots WHERE snapshot_date = ? AND market = ? AND score_version = ?").bind(body.snapshot_date, body.market, SCORE_VERSION),
    ];
    for (const s of body.stocks) {
      stmts.push(env.DB.prepare(
        "INSERT INTO screener_snapshots (snapshot_date, market, stock_code, stock_name, industry, score, total_change, latest_ratio, latest_change, close_price, change_pct, score_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(body.snapshot_date, body.market, s.stock_code, s.stock_name || "", s.industry || "", s.score, s.total_change, s.latest_ratio, s.latest_change, s.close_price ?? null, s.change_pct ?? null, SCORE_VERSION));
    }
    const results = await env.DB.batch(stmts);
    const inserted = results.slice(1).filter(r => r.success).length;
    return jsonResponse({ success: true, message: `儲存 ${inserted} 筆起漲潛力標的`, snapshot_date: body.snapshot_date, market: body.market, score_version: SCORE_VERSION, inserted });
  } catch (err) {
    console.error("handleScreenerSnapshot error:", err);
    return errorResponse("Failed to save snapshot: " + String(err), 500);
  }
}

// ─── handleScreenerHistory (GET) ─────────────────────────────────────────────
async function handleScreenerHistory(request: Request, env: Env): Promise<Response> {
  await initDb(env);
  const url = new URL(request.url);
  const market = url.searchParams.get("market") || "all";
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "100"), 500);
  const date = url.searchParams.get("date") || "";
  const stockCode = url.searchParams.get("stock_code") || "";
  const scoreVersion = parseInt(url.searchParams.get("score_version") || "");
  try {
    let sql = "SELECT * FROM screener_snapshots";
    const params: (string | number)[] = [];
    const conditions: string[] = [];
    if (market !== "all") { conditions.push("market = ?"); params.push(market); }
    if (date) { conditions.push("snapshot_date = ?"); params.push(date); }
    if (stockCode) { conditions.push("stock_code = ?"); params.push(stockCode); }
    if (scoreVersion) { conditions.push("score_version = ?"); params.push(scoreVersion); }
    if (conditions.length) sql += " WHERE " + conditions.join(" AND ");
    sql += " ORDER BY snapshot_date DESC, score_version DESC, score DESC LIMIT ?";
    params.push(limit);
    const result = await env.DB.prepare(sql).bind(...params).all();
    // Get distinct dates for summary
    const datesSql = "SELECT snapshot_date, market, score_version, COUNT(*) as count FROM screener_snapshots GROUP BY snapshot_date, market, score_version ORDER BY snapshot_date DESC, score_version DESC LIMIT 20";
    const datesResult = await env.DB.prepare(datesSql).all();
    return jsonResponse({
      meta: { market, count: (result.results || []).length },
      dates: datesResult.results || [],
      data: result.results || [],
    });
  } catch (err) {
    console.error("handleScreenerHistory error:", err);
    return errorResponse("Failed to query history: " + String(err), 500);
  }
}

// ─── handleUploadCsv ─────────────────────────────────────────────────────────
async function handleUploadCsv(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.includes("multipart/form-data") && !contentType.includes("text/csv") && !contentType.includes("application/octet-stream")) {
    return jsonResponse({ error: "請以 multipart/form-data 上傳 CSV" }, 400);
  }
  let csvText = "", dateParam = "", chunkIndexRaw = "";
  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!file || typeof file === "string") return jsonResponse({ error: "找不到 'file' 欄位" }, 400);
    csvText = await (file as File).text();
    dateParam = (formData.get("date") as string) || "";
    chunkIndexRaw = (formData.get("chunk_index") as string) || "";
  } else {
    csvText = await request.text();
    const url = new URL(request.url);
    dateParam = url.searchParams.get("date") || "";
    chunkIndexRaw = url.searchParams.get("chunk_index") || "";
  }
  if (!csvText.trim()) return jsonResponse({ error: "CSV 內容為空" }, 400);
  const lines = csvText.trim().split(/\r?\n/).filter(l => l.trim());
  const firstCells = lines[0].split(",").map(c => c.trim().replace(/^"|"$/g, ""));
  return handleTdccCsv(lines, firstCells, dateParam, env, chunkIndexRaw);
}

const BRACKET_LEVEL_MAP: Record<string, string> = { "1-999": "1", "1,000-5,000": "2", "5,001-10,000": "3", "10,001-15,000": "4", "15,001-20,000": "5", "20,001-30,000": "6", "30,001-40,000": "7", "40,001-50,000": "8", "50,001-100,000": "9", "100,001-200,000": "10", "200,001-400,000": "11", "400,001-600,000": "12", "600,001-800,000": "13", "800,001-1,000,000": "14", "more than 1,000,001": "15", "差異數調整（說明4）": "16", "total": "17" };
async function handleTdccCsv(lines: string[], firstCells: string[], dateParam: string, env: Env, chunkIndexRaw: string = ""): Promise<Response> {
  const rows = lines.map(l => l.split(",").map(c => c.trim().replace(/^"|"$/g, "")));
  const firstCell = (firstCells[0] || "").trim();
  const isHeader = !/^[0-9A-Za-z]{3,8}$/.test(firstCell);
  const dataRows = isHeader ? rows.slice(1) : rows;
  const header = isHeader ? rows[0].map(h => h.toLowerCase()) : [];
  let dateCol = -1, stockCol = 0, bracketCol = 1, holdersCol = 2, sharesCol = 3, ratioCol = 4;
  if (isHeader) {
    const findCol = (names: string[]) => names.reduce<number>((f, n) => f >= 0 ? f : header.findIndex(h => h.includes(n)), -1);
    const d = findCol(["date", "日期", "scadate"]); const s = findCol(["stock_code", "證券代號", "code", "股票"]);
    const b = findCol(["bracket", "持股", "分級"]); const h = findCol(["holders", "人數"]);
    const sh = findCol(["shares", "股數", "單位數"]); const r = findCol(["ratio", "比例", "佔", "%"]);
    if (d >= 0) dateCol = d; if (s >= 0) stockCol = s; if (b >= 0) bracketCol = b;
    if (h >= 0) holdersCol = h; if (sh >= 0) sharesCol = sh; if (r >= 0) ratioCol = r;
  } else if (/^\d{8}$/.test(firstCell)) { dateCol = 0; stockCol = 1; bracketCol = 2; holdersCol = 3; sharesCol = 4; ratioCol = 5; }
  const expectedCols = isHeader ? header.length : 0;
  const normalizedDataRows = expectedCols > 0 ? dataRows.map(row => { if (row.length <= expectedCols) return row; const overflow = row.length - expectedCols; const merged = row.slice(bracketCol, bracketCol + overflow + 1).join(","); return [...row.slice(0, bracketCol), merged, ...row.slice(bracketCol + overflow + 1)]; }) : dataRows;
  let isoDate = (dateParam || "").replace(/-/g, "");
  if (!isoDate && normalizedDataRows.length > 0 && dateCol >= 0) {
    const v = (normalizedDataRows[0][dateCol] || "").trim();
    if (/^\d{8}$/.test(v)) isoDate = v;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) isoDate = v.replace(/-/g, "");
  }
  if (!isoDate) isoDate = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  let inserted = 0, skipped = 0, errors = 0;
  const isFirstChunk = !chunkIndexRaw || chunkIndexRaw === "0";
  if (isFirstChunk) { try { await env.DB.prepare("DELETE FROM distributions WHERE date = ?").bind(isoDate).run(); } catch(e) { console.error("DELETE error:", e); } }
  let firstError = "";
  const BATCH = 100;
  for (let i = 0; i < normalizedDataRows.length; i += BATCH) {
    const batch = normalizedDataRows.slice(i, i + BATCH);
    if (!batch.length) continue;
    const stmts: D1PreparedStatement[] = [];
    let batchSkipped = 0;
    for (const row of batch) {
      const minCols = Math.max(stockCol, bracketCol, holdersCol, sharesCol, ratioCol) + 1;
      if (row.length < minCols) { skipped++; batchSkipped++; continue; }
      const code = (row[stockCol] || "").replace(/\s/g, "").substring(0, 10);
      if (!code || !/^[0-9A-Za-z]{3,8}$/.test(code)) { skipped++; batchSkipped++; continue; }
      let rowDate = isoDate;
      if (dateCol >= 0 && row[dateCol]) { const raw = row[dateCol].trim(); if (/^\d{8}$/.test(raw)) rowDate = raw; else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) rowDate = raw.replace(/-/g, ""); }
      const rawBracket = (row[bracketCol] || "").trim(); const bracket = (BRACKET_LEVEL_MAP[rawBracket.toLowerCase()] || rawBracket).substring(0, 50);
      const holders = parseInt((row[holdersCol] || "0").replace(/,/g, "")) || 0;
      const shares = parseInt((row[sharesCol] || "0").replace(/,/g, "")) || 0;
      const ratio = parseFloat((row[ratioCol] || "0").replace(/,/g, "")) || 0;
      stmts.push(env.DB.prepare("INSERT INTO distributions (stock_code, date, bracket, holders, shares, ratio) VALUES (?,?,?,?,?,?)").bind(code, rowDate, bracket, holders, shares, ratio));
    }
    if (!stmts.length) continue;
    try {
      const results = await env.DB.batch(stmts);
      const ok = results.filter(r => r.success).length;
      inserted += ok; errors += stmts.length - ok;
    } catch(e) { if (!firstError) firstError = e instanceof Error ? e.message : String(e); errors += stmts.length; }
  }
  try { await invalidateHolderCaches(env); } catch (e) { console.error("cache clear error:", e); }
  return jsonResponse({ success: inserted > 0, source: "tdcc", message: `TDCC：匯入 ${inserted} 筆，略過 ${skipped} 筆，失敗 ${errors} 筆`, date: isoDate, total_rows: dataRows.length, inserted, skipped, errors, ...(firstError ? { first_error: firstError } : {}) });
}

// ─── handleStockDetail ──────────────────────────────────────────────────────
async function handleStockDetail(request: Request, env: Env, stockCode: string): Promise<Response> {
  if (!stockCode || !/^[0-9A-Z]{4,8}$/i.test(stockCode)) return errorResponse("Invalid stock code");
  const code = stockCode.toUpperCase();
  const cacheKey = `${CACHE_PREFIX.stockDetail}${code}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });
  try {
    const datesResult = await env.DB.prepare("SELECT DISTINCT date FROM holder_distribution ORDER BY date DESC LIMIT 13").all(); // 06/05 當週資料已於重新上傳後修正，恢復納入計算
    const allDates = (datesResult.results || []).map((r: Record<string, unknown>) => r.date as string).sort();
    if (allDates.length < 2) return errorResponse("Insufficient data", 404);
    const weekDates = allDates.slice(-12);
    const prevDate = allDates.length > 12 ? allDates[allDates.length - 13] : allDates[0];
    const allNeeded = [...new Set([prevDate, ...weekDates])];
    const datesList = allNeeded.map(d => `'${d}'`).join(",");
    const sql = `
      SELECT hd.date, hd.bracket, hd.holders, hd.shares, hd.ratio, si.stock_name, si.market, si.industry
      FROM holder_distribution hd
      LEFT JOIN stock_info si ON hd.stock_code = si.stock_code
      WHERE hd.stock_code = ? AND hd.date IN (${datesList})
      ORDER BY hd.date ASC
    `;
    const result = await env.DB.prepare(sql).bind(code).all();
    const rawRows = (result.results || []) as unknown as Array<BracketLike & { date: string; stock_name: string; market: string; industry: string }>;
    if (!rawRows.length) return errorResponse("Stock not found", 404);
    const stockName = rawRows[0].stock_name || "";
    const market = rawRows[0].market || "";
    const industry = rawRows[0].industry || "";
    const rowsByDate = new Map<string, BracketLike[]>();
    for (const r of rawRows) {
      const list = rowsByDate.get(r.date);
      if (list) list.push(r); else rowsByDate.set(r.date, [r]);
    }
    const rows = [...rowsByDate].map(([date, brackets]) => {
      const total = brackets.find(b => Number(b.bracket) === TOTAL_BRACKET);
      return { date, ...summarizeWeek(brackets), total_holders: total?.holders || 0, total_shares: total?.shares || 0 };
    });
    const latestRow = rows[rows.length - 1];
    const prevRow = rows.find(r => r.date === prevDate) || rows[0];
    const big_holder_trend = ratioChange(latestRow.big, prevRow.big);
    const upper_holder_trend = ratioChange(latestRow.upper, prevRow.upper);
    const mid_holder_trend = ratioChange(latestRow.mid, prevRow.mid);
    const small_holder_trend = ratioChange(latestRow.small, prevRow.small);
    const total_holders = latestRow.total_holders; const total_shares = latestRow.total_shares; const prev_total_shares = prevRow.total_shares;
    let price = null;
    try {
      // First try D1 stock_prices table (covers both TWSE and TPEX from scheduled job)
      const priceRow = await env.DB.prepare(
        'SELECT close, change, change_pct FROM stock_prices WHERE stock_code = ? ORDER BY trade_date DESC LIMIT 1'
      ).bind(code).first() as { close: number; change: number; change_pct: number } | null;
      if (priceRow && priceRow.close > 0) {
        price = { close: priceRow.close, change: priceRow.change, change_pct: priceRow.change_pct };
      } else {
        // Fall back to live TWSE API (for TWSE stocks not yet in D1)
        const twsePrices = await fetchTwsePrices();
        price = twsePrices.get(code) || null;
        // If still not found and looks like TPEX code range, try TPEX OpenAPI
        if (!price && /^[456789]/.test(code)) {
          const tpexPrices = await fetchTpexPrices([code]);
          price = tpexPrices.get(code) || null;
        }
      }
    } catch(e) { console.error('price fetch for stock detail error:', e); }
    const responseData = {
      stock_code: code, stock_name: stockName, market, industry,
      big_holder_trend, upper_holder_trend, mid_holder_trend, small_holder_trend, total_holders,
          capital_reduction_suspected: ((total_holders > 0 && total_holders < 100) || (total_shares > 0 && prev_total_shares > 0 && total_shares < prev_total_shares * 0.97)),
      latest_ratio: latestRow.big, latest_ratio_1000: latestRow.mega,
      price,
      week_dates: weekDates,
      weekly_ratios: rows.map(r => ({ date: r.date, big: r.big, mega: r.mega, upper: r.upper, mid: r.mid, small: r.small }))
    };
    const responseText = JSON.stringify(responseData);
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: 1800 });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) {
    console.error("handleStockDetail error:", err);
    return errorResponse("Database query failed", 500);
  }
}

// ─── handleTechnical (FinMind: daily volume / KD / MACD) ────────────────────
async function handleTechnical(request: Request, env: Env, stockCode: string): Promise<Response> {
  if (!stockCode || !/^[0-9A-Z]{4,8}$/i.test(stockCode)) return errorResponse("Invalid stock code");
  const code = stockCode.toUpperCase();
  const cacheKey = `technical:v1:${code}`;
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });

  if (!env.FINMIND_TOKEN) {
    return errorResponse("FINMIND_TOKEN not configured on this Worker (set via: wrangler secret put FINMIND_TOKEN)", 501);
  }

  try {
    await initKlineDb(env);

    const latestRow = await env.DB.prepare(
      "SELECT MAX(trade_date) as d FROM stock_kline WHERE stock_code = ?"
    ).bind(code).first() as { d: string | null } | null;
    const latestCached = latestRow?.d || "";

    const now = new Date();
    const twNow = new Date(now.getTime() + 8 * 3600000);
    const todayTW = twNow.toISOString().slice(0, 10).replace(/-/g, "");

    // Only hit FinMind once per day per stock (free-tier friendly); otherwise serve from D1
    if (!latestCached || latestCached < todayTW) {
      let startDate: string;
      if (latestCached) {
        const y = latestCached.slice(0, 4), m = latestCached.slice(4, 6), d = latestCached.slice(6, 8);
        startDate = new Date(new Date(`${y}-${m}-${d}`).getTime() - 5 * 86400000).toISOString().slice(0, 10);
      } else {
        // Need ~200 calendar days of history so EMA26/DEA9 have stabilized
        startDate = new Date(twNow.getTime() - 200 * 86400000).toISOString().slice(0, 10);
      }
      try {
        const klineRows = await fetchFinMindKline(code, env.FINMIND_TOKEN, startDate);
        if (klineRows.length > 0) {
          const stmts = klineRows.map(r => env.DB.prepare(
            "INSERT OR REPLACE INTO stock_kline (stock_code, trade_date, open, high, low, close, volume, updated_at) VALUES (?,?,?,?,?,?,?,datetime('now'))"
          ).bind(code, r.date, r.open, r.high, r.low, r.close, r.volume));
          for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
        }
      } catch (e) {
        console.error("FinMind fetch error:", e);
        // fall through and serve whatever is already cached in D1
      }
    }

    const histResult = await env.DB.prepare(
      "SELECT trade_date as date, open, high, low, close, volume FROM stock_kline WHERE stock_code = ? ORDER BY trade_date ASC"
    ).bind(code).all();
    const rows = (histResult.results || []) as unknown as KlineRow[];
    if (rows.length < 2) return errorResponse("Insufficient K-line data from FinMind (check token / free-tier quota / stock code)", 404);

    const kd = calcKD(rows);
    const macd = calcMACD(rows);
    const N = 30; // return recent 30 trading days for charting
    const start = Math.max(0, rows.length - N);
    const series = rows.slice(start).map((r, idx) => {
      const i = start + idx;
      return {
        date: r.date,
        close: r.close,
        volume: r.volume,
        k: Math.round(kd[i].k * 100) / 100,
        d: Math.round(kd[i].d * 100) / 100,
        dif: Math.round(macd[i].dif * 100) / 100,
        dea: Math.round(macd[i].dea * 100) / 100,
        hist: Math.round(macd[i].hist * 100) / 100,
      };
    });
    const latest = series[series.length - 1];

    const responseData = { stock_code: code, source: "finmind", latest, series };
    const responseText = JSON.stringify(responseData);
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: 3600 * 4 });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) {
    console.error("handleTechnical error:", err);
    return errorResponse("Technical indicator query failed: " + String(err), 500);
  }
}

// ─── handleAllStocks ──────────────────────────────────────────────────────────
async function handleAllStocks(env: Env): Promise<Response> {
  const cacheKey = 'allstocks:v1';
  const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
  if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, "X-Cache": "HIT" } });
  try {
    const result = await env.DB.prepare("SELECT DISTINCT stock_code FROM holder_distribution WHERE stock_code NOT LIKE '0%' ORDER BY stock_code ASC").all();
    const stocks = (result.results || []).map((r: Record<string, unknown>) => ({ stock_code: r.stock_code as string }));
    const responseText = JSON.stringify({ count: stocks.length, stocks });
    if (env.CACHE) await env.CACHE.put(cacheKey, responseText, { expirationTtl: 3600 });
    return new Response(responseText, { headers: CORS_HEADERS });
  } catch (err) {
    return errorResponse("Query failed", 500);
  }
}

// ─── handleUpsertStock (POST) ────────────────────────────────────────────────
// Upsert bracket data for a specific stock on specific dates
// Body: { stock_code: string, dates: { [date: string]: { bracket: number, holders: number, shares: number, ratio: number }[] } }
async function handleUpsertStock(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
  try {
    const body = await request.json() as {
      stock_code: string;
      dates: Record<string, Array<{ bracket: number; holders: number; shares: number; ratio: number }>>;
    };
    if (!body.stock_code || !body.dates) return errorResponse("stock_code and dates required");
    const code = body.stock_code.trim().toUpperCase();
    if (!/^[0-9A-Z]{3,8}$/.test(code)) return errorResponse("Invalid stock code");

    const stmts: D1PreparedStatement[] = [];
    let total = 0;
    for (const [date, brackets] of Object.entries(body.dates)) {
      if (!/^\d{8}$/.test(date)) continue;
      for (const b of brackets) {
        stmts.push(env.DB.prepare(
          "INSERT OR REPLACE INTO distributions (stock_code, date, bracket, holders, shares, ratio) VALUES (?,?,?,?,?,?)"
        ).bind(code, date, String(b.bracket), b.holders, b.shares, b.ratio));
        total++;
      }
    }
    if (!stmts.length) return errorResponse("No valid data to insert");
    const results = await env.DB.batch(stmts);
    const inserted = results.filter(r => r.success).length;
    // Invalidate cache for this stock
    if (env.CACHE) {
      await env.CACHE.delete(`dist:${code}`);
      await env.CACHE.delete(`${CACHE_PREFIX.stockDetail}${code}`);
      // Also clear big-holder-changes / top-changes caches
      await invalidateHolderCaches(env);
    }
    return jsonResponse({ success: true, stock_code: code, total_stmts: total, inserted, errors: total - inserted });
  } catch (err) {
    console.error("handleUpsertStock error:", err);
    return errorResponse("Upsert failed: " + String(err), 500);
  }
}


// ─── handleFixDates (POST) ───────────────────────────────────────────────────
// Fix date format: convert "YYYY-MM-DD" → "YYYYMMDD" in distributions table
async function handleFixDates(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
  try {
    // Find all bad-format dates (YYYY-MM-DD)
    const badDates = await env.DB.prepare(
      "SELECT DISTINCT date FROM distributions WHERE date LIKE '____-__-__'"
    ).all();
    const badDateList = (badDates.results || []).map((r: Record<string, unknown>) => r.date as string);
    if (!badDateList.length) return jsonResponse({ success: true, message: "No bad dates found", fixed: 0 });

    let fixed = 0, deleted = 0, errors = 0;
    for (const badDate of badDateList) {
      const goodDate = badDate.replace(/-/g, '');
      const existing = await env.DB.prepare(
        "SELECT COUNT(*) as cnt FROM distributions WHERE date = ?"
      ).bind(goodDate).first() as { cnt: number } | null;
      
      if (existing && existing.cnt > 0) {
        const del = await env.DB.prepare(
          "DELETE FROM distributions WHERE date = ?"
        ).bind(badDate).run();
        deleted += del.meta?.changes || 0;
      } else {
        const upd = await env.DB.prepare(
          "UPDATE distributions SET date = ? WHERE date = ?"
        ).bind(goodDate, badDate).run();
        fixed += upd.meta?.changes || 0;
      }
    }
    
    if (env.CACHE) {
      await env.CACHE.delete('allstocks:v1');
      await invalidateHolderCaches(env);
    }
    return jsonResponse({ success: true, bad_dates: badDateList, fixed, deleted, errors });
  } catch (err) {
    console.error("handleFixDates error:", err);
    return errorResponse("Fix dates failed: " + String(err), 500);
  }
}

// ─── handleSupplementNorway (POST) ──────────────────────────────────────────
// Bulk supplement missing week data from norway.twsthr.info TopWeek scrape
// Body: { stocks: [{code, r0508, r0515, r0522, r0529}], force?: boolean }
async function handleSupplementNorway(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return errorResponse("Method Not Allowed", 405);
  try {
    const body = await request.json() as {
      stocks: Array<{ code: string; r0508: number; r0515: number; r0522: number; r0529: number }>;
      force?: boolean;
    };
    if (!body.stocks?.length) return errorResponse("stocks array required");
    const force = body.force || false;
    const targetDates = ['20260508', '20260515', '20260522', '20260529'];
    
    let processed = 0, skipped = 0, errors = 0;
    const allStmts: D1PreparedStatement[] = [];
    
    for (const stock of body.stocks) {
      const code = (stock.code || '').trim().toUpperCase();
      if (!code || !/^[0-9A-Z]{3,8}$/.test(code)) { errors++; continue; }
      const ratios: Record<string, number> = {
        '20260508': stock.r0508 || 0,
        '20260515': stock.r0515 || 0,
        '20260522': stock.r0522 || 0,
        '20260529': stock.r0529 || 0,
      };
      
      if (!force) {
        const dateList = targetDates.map(d => "'" + d + "'").join(',');
        const existing = await env.DB.prepare(
          `SELECT date, SUM(CASE WHEN CAST(bracket AS INTEGER) >= 10 AND bracket != '17' THEN ratio ELSE 0 END) as big_ratio
           FROM distributions WHERE stock_code = ? AND date IN (${dateList}) GROUP BY date`
        ).bind(code).all();
        const rows = existing.results as Array<{date: string; big_ratio: number}>;
        if (rows.length >= 3) {
          const vals = rows.map(r => Math.round((r.big_ratio || 0) * 100));
          const allSame = vals.length > 1 && vals.every(v => v === vals[0]);
          const allNonZero = vals.every(v => v > 0);
          if (!allSame && allNonZero) { skipped++; continue; }
        }
      }
      
      for (const date of targetDates) {
        const ratio = ratios[date];
        if (!ratio || ratio <= 0) continue;
        allStmts.push(env.DB.prepare("DELETE FROM distributions WHERE stock_code = ? AND date = ?").bind(code, date));
        allStmts.push(env.DB.prepare(
          "INSERT OR REPLACE INTO distributions (stock_code, date, bracket, holders, shares, ratio) VALUES (?,?,?,?,?,?)"
        ).bind(code, date, '10', 0, 0, ratio));
        allStmts.push(env.DB.prepare(
          "INSERT OR REPLACE INTO distributions (stock_code, date, bracket, holders, shares, ratio) VALUES (?,?,?,?,?,?)"
        ).bind(code, date, '17', 0, 0, 100));
      }
      processed++;
    }
    
    let inserted = 0;
    const BATCH = 90;
    for (let i = 0; i < allStmts.length; i += BATCH) {
      try {
        const results = await env.DB.batch(allStmts.slice(i, i + BATCH));
        inserted += results.filter(r => r.success).length;
      } catch (e) { errors++; }
    }
    
    if (env.CACHE) {
      await invalidateHolderCaches(env);
      await env.CACHE.delete('allstocks:v1');
    }
    
    return jsonResponse({ 
      success: true, 
      total_stocks: body.stocks.length,
      processed, skipped, errors,
      stmts_count: allStmts.length,
      inserted
    });
  } catch (err) {
    console.error("handleSupplementNorway error:", err);
    return errorResponse("Supplement failed: " + String(err), 500);
  }
}

// ─── Stock Prices Table ────────────────────────────────────────────────────
async function initPricesDb(env: Env): Promise<void> {
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS stock_prices (
        stock_code TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        close REAL,
        change REAL,
        change_pct REAL,
        updated_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (stock_code, trade_date)
      )
    `).run();
  } catch(e) {
    console.error("initPricesDb error:", e);
  }
}

// ─── handleFetchAndSavePrices ────────────────────────────────────────────────
// Fetch TWSE + TPEX prices and save to stock_prices table
// Uses TWSE MI_INDEX to get actual trade date (not today's calendar date)
async function handleFetchAndSavePrices(env: Env): Promise<{ success: boolean; message: string; trade_date?: string; saved?: number }> {
  try {
    await initPricesDb(env);

    // ── Step 1: Get actual trade date from APIs ──────────────────────────────
    // Strategy: fetch TPEX (has CDate per row) or TWSE MI_INDEX, validate <= today TW
    const now0 = new Date();
    const twNow0 = new Date(now0.getTime() + 8 * 3600000);
    const todayTW = twNow0.toISOString().slice(0, 10).replace(/-/g, ''); // YYYYMMDD today in TW
    const twHour = twNow0.getUTCHours(); // hour in TW time
    let tradeDate = '';
    // Fetch trading date directly from TWSE (most reliable)
    try {
      const twseDate = await fetch('https://www.twse.com.tw/exchangeReport/STOCK_DAY_ALL?response=json', {
        headers: { 'User-Agent': 'MSH-API/2.0', 'Cache-Control': 'no-cache' },
        cf: { cacheTtl: 0, cacheEverything: false },
      });
      if (twseDate.ok) {
        const tdata = await twseDate.json() as { date?: string };
        if (tdata.date && /^\d{8}$/.test(tdata.date)) tradeDate = tdata.date;
      }
    } catch (_) {}

    // Try TPEX first — it often has CDate in each row: "2026/06/15"
    if (!tradeDate) { // only use TPEX if the primary TWSE STOCK_DAY_ALL date wasn't found
      try {
      const tpexRes = await fetch('https://www.tpex.org.tw/openapi/v1/exchangeReport/DAILY_CLOSE_QUOTES', {
        headers: { 'User-Agent': 'MSH-API/2.0', 'Cache-Control': 'no-cache' },
        cf: { cacheTtl: 0, cacheEverything: false },
      });
      if (tpexRes.ok) {
        const tpexData = await tpexRes.json() as Array<{ CDate?: string; SecuritiesCompanyCode?: string }>;
        if (Array.isArray(tpexData) && tpexData.length > 0) {
          const cdateRaw = tpexData[0].CDate || '';
          // CDate format: "2026/06/15" → "20260615"
          const d = cdateRaw.replace(/\//g, '');
          if (/^\d{8}$/.test(d) && d <= todayTW) {
            tradeDate = d;
            console.log('Got trade date from TPEX CDate:', tradeDate);
          }
        }
      }
    } catch (e) { console.warn('TPEX date fetch failed:', e); }
    }

    // Try TWSE MI_INDEX if TPEX failed
    if (!tradeDate) {
      try {
        const miRes = await fetch('https://openapi.twse.com.tw/v1/exchangeReport/MI_INDEX', {
          headers: { 'User-Agent': 'MSH-API/2.0', 'Cache-Control': 'no-cache' },
          cf: { cacheTtl: 0, cacheEverything: false },
        });
        if (miRes.ok) {
          const miData = await miRes.json() as Array<{ Date?: string }>;
          if (Array.isArray(miData) && miData.length > 0 && miData[0].Date) {
            const d = String(miData[0].Date).replace(/\//g, '');
            if (/^\d{8}$/.test(d) && d <= todayTW) {
              tradeDate = d;
              console.log('Got trade date from MI_INDEX:', tradeDate);
            }
          }
        }
      } catch (e) { console.warn('MI_INDEX fetch failed:', e); }
    }

    // Fallback: use yesterday TW if after 14:00 TW (market closed), else day before
    if (!tradeDate) {
      // Use today if market may be open (before 14:00 TW), else use yesterday
      const offsetDays = twHour >= 14 ? 0 : -1;
      const fallback = new Date(twNow0.getTime() + offsetDays * 86400000);
      tradeDate = fallback.toISOString().slice(0, 10).replace(/-/g, '');
      // Skip weekends: if Saturday(6) use Friday, if Sunday(0) use Friday
      const dow = fallback.getUTCDay();
      if (dow === 6) tradeDate = new Date(fallback.getTime() - 86400000).toISOString().slice(0, 10).replace(/-/g, '');
      if (dow === 0) tradeDate = new Date(fallback.getTime() - 2 * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
      console.log('Using fallback trade date:', tradeDate);
    }

    console.log('Final trade date:', tradeDate, 'Today TW:', todayTW);

        // ── Step 2: Fetch prices from TWSE + TPEX ────────────────────────────────
    // 上市：TWSE OpenAPI；上櫃：櫃買 OpenAPI（各一個請求取得全市場）
    const [twsePrices, tpexPrices] = await Promise.all([fetchTwsePrices(), fetchTpexPrices()]);
    const allPrices = new Map<string, PriceInfo>();
    for (const [k, v] of twsePrices) allPrices.set(k, v);
    for (const [k, v] of tpexPrices) allPrices.set(k, v);
    

    // ── Step 2b: Freshness guard — detect stale (未更新) source data ──────────
    // openapi.twse.com.tw's STOCK_DAY_ALL snapshot has no date field of its own,
    // so if it hasn't refreshed yet it will silently keep serving the previous
    // trading day's numbers even though tradeDate (derived from TPEX CDate /
    // MI_INDEX) has already advanced to a new day. Without this guard, stale
    // prices get saved under the new tradeDate label (e.g. Friday's close saved
    // as Monday's) — this is what caused 2330 to show a wrong 08/03 收盤 that
    // was actually 07/31's price.
    try {
      const prevRow = await env.DB.prepare(
        'SELECT trade_date FROM stock_prices WHERE trade_date < ? ORDER BY trade_date DESC LIMIT 1'
      ).bind(tradeDate).first() as { trade_date: string } | null;
      if (prevRow?.trade_date && prevRow.trade_date !== tradeDate) {
        const prevPricesResult = await env.DB.prepare(
          'SELECT stock_code, close, change FROM stock_prices WHERE trade_date = ?'
        ).bind(prevRow.trade_date).all();
        const prevMap = new Map<string, { close: number; change: number }>();
        for (const row of prevPricesResult.results || []) {
          const r = row as { stock_code: string; close: number; change: number };
          prevMap.set(r.stock_code, { close: r.close, change: r.change });
        }
        let compared = 0, identical = 0;
        for (const [code, p] of twsePrices) {
          const prev = prevMap.get(code);
          if (!prev) continue;
          compared++;
          if (prev.close === p.close && prev.change === p.change) identical++;
        }
        // If the vast majority of TWSE stocks are byte-identical to the prior
        // stored trading day, the upstream source almost certainly hasn't
        // refreshed yet — refuse to save mislabeled stale data.
        if (compared >= 50 && identical / compared > 0.9) {
          console.warn(`Stale source data detected: ${identical}/${compared} TWSE stocks identical to ${prevRow.trade_date}; skipping save for ${tradeDate}`);
          return { success: false, message: `偵測到來源資料尚未更新（與 ${prevRow.trade_date} 幾乎完全相同），已略過儲存 ${tradeDate} 的股價，避免標記錯誤日期` };
        }
      }
    } catch (e) { console.warn('Freshness guard check failed:', e); }
if (allPrices.size === 0) return { success: false, message: 'No price data fetched (market may be closed)' };

    // ── Step 3: Batch insert into D1 ─────────────────────────────────────────
    const stmts: D1PreparedStatement[] = [];
    for (const [code, p] of allPrices) {
      stmts.push(env.DB.prepare(
        'INSERT OR REPLACE INTO stock_prices (stock_code, trade_date, close, change, change_pct, updated_at) VALUES (?,?,?,?,?,datetime(\'now\'))'
      ).bind(code, tradeDate, p.close, p.change, p.change_pct));
    }
    let saved = 0;
    const BATCH = 200;
    for (let i = 0; i < stmts.length; i += BATCH) {
      const results = await env.DB.batch(stmts.slice(i, i + BATCH));
      saved += results.filter(r => r.success).length;
    }

        // ── Step 3b: Clean up stale entries stored under wrong calendar date ─────────
    // todayTW is computed in Step 1; if actual trade date differs, delete wrong entries
    if (todayTW !== tradeDate) {
      try {
        await env.DB.prepare('DELETE FROM stock_prices WHERE trade_date != ?').bind(tradeDate).run();
        console.log('Deleted stale entries for calendar date ' + todayTW);
      } catch (e) { console.warn('Cleanup stale dates failed:', e); }
    }

// ── Step 4: Invalidate KV cache ──────────────────────────────────────────
    if (env.CACHE) {
      await env.CACHE.delete('prices:latest');
      await env.CACHE.delete('prices:date');
      // big-holder-changes 回應內含股價，股價更新後一併清除（排程稍後會預熱）
      try { await invalidateHolderCaches(env); } catch (e) { console.error("cache clear error:", e); }
    }
    console.log(`Prices saved: ${saved} stocks for ${tradeDate}`);
    return { success: true, message: `Saved ${saved} prices for ${tradeDate}`, trade_date: tradeDate, saved };
  } catch (err) {
    console.error("handleFetchAndSavePrices error:", err);
    return { success: false, message: String(err) };
  }
}

// ─── handleGetPrices ─────────────────────────────────────────────────────────
// GET /api/prices?codes=2330,2317&date=20260615
async function handleGetPrices(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const dateParam = url.searchParams.get('date') || '';
  const codesParam = url.searchParams.get('codes') || '';
  const cacheKey = 'prices:latest';
  if (!codesParam && !dateParam) {
    const cached = env.CACHE ? await env.CACHE.get(cacheKey) : null;
    if (cached) return new Response(cached, { headers: { ...CORS_HEADERS, 'X-Cache': 'HIT' } });
  }
  try {
    await initPricesDb(env);
    let tradeDate = dateParam;
    if (!tradeDate) {
      const latest = await env.DB.prepare(
        'SELECT trade_date FROM stock_prices ORDER BY trade_date DESC LIMIT 1'
      ).first() as { trade_date: string } | null;
      tradeDate = latest?.trade_date || '';
    }
    if (!tradeDate) return jsonResponse({ trade_date: null, count: 0, data: {} });
    let sql: string;
    let params: (string | number)[];
    if (codesParam) {
      const codes = codesParam.split(',').map((c: string) => c.trim()).filter(Boolean).slice(0, 500);
      const placeholders = codes.map(() => '?').join(',');
      sql = `SELECT stock_code, close, change, change_pct FROM stock_prices WHERE trade_date = ? AND stock_code IN (${placeholders})`;
      params = [tradeDate, ...codes];
    } else {
      sql = 'SELECT stock_code, close, change, change_pct FROM stock_prices WHERE trade_date = ?';
      params = [tradeDate];
    }
    const result = await env.DB.prepare(sql).bind(...params).all();
    const priceMap: Record<string, { close: number; change: number; change_pct: number }> = {};
    for (const row of result.results || []) {
      const r = row as { stock_code: string; close: number; change: number; change_pct: number };
      priceMap[r.stock_code] = { close: r.close, change: r.change, change_pct: r.change_pct };
    }
    const responseData = { trade_date: tradeDate, count: Object.keys(priceMap).length, data: priceMap };
    const text = JSON.stringify(responseData);
    if (!codesParam && !dateParam && env.CACHE) {
      await env.CACHE.put(cacheKey, text, { expirationTtl: PRICES_CACHE_TTL });
    }
    return new Response(text, { headers: CORS_HEADERS });
  } catch (err) {
    console.error("handleGetPrices error:", err);
    return errorResponse("Prices query failed", 500);
  }
}
// ─── handleFetchFinMindDistribution：用 FinMind 補一天全市場股權分散表 ──────────
async function handleFetchFinMindDistribution(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);
    if (!env.FINMIND_TOKEN) {
          return errorResponse("FINMIND_TOKEN not configured on this Worker (set via: wrangler secret put FINMIND_TOKEN)", 501);
    }
    const url = new URL(request.url);
    const dateParam = (url.searchParams.get("date") || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return errorResponse("請提供 ?date=YYYY-MM-DD", 400);
    const isoDate = dateParam.replace(/-/g, "");

    const apiUrl = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockHoldingSharesPer&start_date=${dateParam}&end_date=${dateParam}&token=${encodeURIComponent(env.FINMIND_TOKEN)}`;
    const res = await fetch(apiUrl, { headers: { "User-Agent": "MSH-API/3.0" }, cf: { cacheTtl: 0, cacheEverything: false } });
    if (!res.ok) return errorResponse(`FinMind API error: ${res.status}`, 502);
    const json = await res.json() as { data?: Array<{ stock_id: string; HoldingSharesLevel: string; people: number; unit: number; percent: number }> };
    const rows = json.data || [];
    if (!rows.length) return jsonResponse({ success: false, message: "FinMind 該日期沒有資料", date: isoDate });

    await env.DB.prepare("DELETE FROM distributions WHERE date = ? OR date = ?").bind(isoDate, dateParam).run();

    let inserted = 0, skipped = 0, errors = 0, firstError = "";
    const BATCH = 100;
    for (let i = 0; i < rows.length; i += BATCH) {
          const batch = rows.slice(i, i + BATCH);
          const stmts: D1PreparedStatement[] = [];
          for (const row of batch) {
                  const code = (row.stock_id || "").trim();
                  if (!code || !/^[0-9A-Za-z]{3,8}$/.test(code)) { skipped++; continue; }
                  const rawBracket = (row.HoldingSharesLevel || "").trim();
                  const bracket = (BRACKET_LEVEL_MAP[rawBracket.toLowerCase()] || rawBracket).substring(0, 50);
                  const holders = row.people || 0;
                  const shares = row.unit || 0;
                  const ratio = row.percent || 0;
                  stmts.push(env.DB.prepare("INSERT INTO distributions (stock_code, date, bracket, holders, shares, ratio) VALUES (?,?,?,?,?,?)").bind(code, isoDate, bracket, holders, shares, ratio));
          }
          if (!stmts.length) continue;
          try {
                  const results = await env.DB.batch(stmts);
                  const ok = results.filter(r => r.success).length;
                  inserted += ok; errors += stmts.length - ok;
          } catch (e) { if (!firstError) firstError = e instanceof Error ? e.message : String(e); errors += stmts.length; }
    }
    if (env.CACHE) {
            try {
                      await invalidateHolderCaches(env);
                      const distList = await env.CACHE.list({ prefix: "dist:" });
                      for (const k of distList.keys) await env.CACHE.delete(k.name);
            } catch (e) { console.error("cache clear error:", e); }
    }
    return jsonResponse({ success: inserted > 0, source: "finmind", message: `FinMind：匯入 ${inserted} 筆，略過 ${skipped} 筆，失敗 ${errors} 筆`, date: isoDate, total_rows: rows.length, inserted, skipped, errors, ...(firstError ? { first_error: firstError } : {}) });
}

// ─── handleRefreshPrices (POST) ──────────────────────────────────────────────
// Manual trigger for price refresh
async function handleRefreshPrices(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return errorResponse('Method Not Allowed', 405);
  const result = await handleFetchAndSavePrices(env);
  return jsonResponse(result);
}

const SATURDAY_PREWARM_CRON = "30 9 * * 6"; // 台灣時間週六 17:30（TDCC 爬蟲 16:00 之後）

// ─── Cache Prewarm ───────────────────────────────────────────────────────────
// 依前端實際使用的參數組合預先計算並寫入 KV，讓使用者不會碰到冷啟動。
const PREWARM_QUERIES: string[] = [
  "/api/big-holder-changes?market={m}&limit=5000&sort=total_change&weeks=12&include_price=1", // 起漲潛力 / 持股背離
  "/api/big-holder-changes?market={m}&limit=5000&sort=latest_change&weeks=6&include_price=1", // 本週異動
  "/api/big-holder-changes?market={m}&limit=50&sort=total_change&weeks=12&include_price=1",   // 12週熱力圖
  "/api/big-holder-changes?market={m}&limit=5000&sort=total_change&weeks=6&include_price=1",  // SkillDashboard
  "/api/big-holder-changes?market={m}&limit=5000&sort=total_change&weeks=6",                  // MarketTabs
];

async function prewarmCaches(env: Env): Promise<{ warmed: number; failed: number; ms: number }> {
  const t0 = Date.now();
  let warmed = 0, failed = 0;
  const run = async (path: string, handler: (req: Request, env: Env) => Promise<Response>) => {
    try {
      const res = await handler(new Request("https://prewarm.internal" + path), env);
      await res.arrayBuffer();
      if (res.ok) warmed++; else failed++;
    } catch (e) { failed++; console.error("prewarm error:", path, e); }
  };
  // 依序執行，避免同時對 D1 發出大量彙總查詢
  for (const m of ["twse", "tpex"]) {
    for (const q of PREWARM_QUERIES) await run(q.replace("{m}", m), handleBigHolderChanges);
  }
  await run("/api/big-holder-changes?market=twse&limit=1&weeks=1", handleBigHolderChanges); // Header
  await run("/api/prices", handleGetPrices);
  const ms = Date.now() - t0;
  console.log(`prewarm: ${warmed} ok, ${failed} failed, ${ms}ms`);
  return { warmed, failed, ms };
}

// ─── Main Router ─────────────────────────────────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/big-holder-changes" || path === "/api/big-holder-changes/") return handleBigHolderChanges(request, env);
    if (path === "/api/top-changes" || path === "/api/top-changes/") return handleTopChanges(request, env);
    if (path === "/api/search" || path === "/api/search/") return handleSearch(request, env);
    if (path === "/api/stats" || path === "/api/stats/") return handleStats(env);
    if (path === "/api/upload-csv" || path === "/api/upload-csv/") return handleUploadCsv(request, env);
    if (path === "/api/industries" || path === "/api/industries/") return handleIndustries(request, env);
    if (path === "/api/concepts" || path === "/api/concepts/") return handleConcepts(request, env);
    if (path === "/api/admin/concepts" && request.method === "POST") return handleAdminConceptsUpsert(request, env);
    if (path === "/api/admin/concepts" && request.method === "GET") return handleAdminConceptsList(env);
    if (path === "/api/screener-snapshot" || path === "/api/screener-snapshot/") return handleScreenerSnapshot(request, env);
    if (path === "/api/screener-history" || path === "/api/screener-history/") return handleScreenerHistory(request, env);
    const distMatch = path.match(/^\/api\/distribution\/([A-Z0-9]+)$/i);
  const stockMatch = path.match(/^\/api\/stock\/([A-Z0-9]+)$/i);
  if (stockMatch) return handleStockDetail(request, env, stockMatch[1]);
    const techMatch = path.match(/^\/api\/technical\/([A-Z0-9]+)$/i);
    if (techMatch) return handleTechnical(request, env, techMatch[1]);
  if (path === "/api/all-stocks" || path === "/api/all-stocks/") return handleAllStocks(env);
  if (path === "/api/upsert-stock" || path === "/api/upsert-stock/") return handleUpsertStock(request, env);
    if (path === "/api/fix-dates" || path === "/api/fix-dates/") return handleFixDates(request, env);
    if (path === "/api/supplement-norway" || path === "/api/supplement-norway/") return handleSupplementNorway(request, env);
    if (distMatch) return handleDistribution(request, env, distMatch[1].toUpperCase());
    if (path === "/" || path === "/api") {
      return jsonResponse({
        service: "MSH API", version: "3.0.0",
        description: "股權分散表大股東籌碼分析 API",
        endpoints: [
          "GET /api/big-holder-changes?market=twse|tpex|etf|all&limit=5000&sort=total_change&weeks=6&include_price=1&industry=&etf_only=0",
          "GET /api/distribution/:stockCode",
          "GET /api/top-changes?type=increase|decrease&market=twse|tpex|etf|all&limit=20",
          "GET /api/search?q=keyword",
          "GET /api/stats",
          "GET /api/technical/:stockCode (daily volume + KD + MACD, requires FINMIND_TOKEN)",
          "GET /api/industries?market=twse|tpex",
      "GET /api/concepts?market=twse|tpex (概念股標籤與 stock_code 對應清單)",
      "POST /api/admin/concepts {stock_code, concepts:[]} (覆寫該股票的概念標籤)",
      "GET /api/admin/concepts (列出全部概念股標籤)",
          "POST /api/upload-csv (multipart/form-data: file, date?)",
          "POST /api/screener-snapshot {snapshot_date, market, score_version:2, stocks:[]}",
          "GET /api/screener-history?market=all&date=&stock_code=&score_version=&limit=100",
                    "POST /api/admin/fetch-finmind-distribution?date=YYYY-MM-DD (重抓單日全市場股權分散表，需 FINMIND_TOKEN)",
        ],
      });
    }
        if (path === "/api/prices" || path === "/api/prices/") return handleGetPrices(request, env);
    if (path === "/api/refresh-prices" || path === "/api/refresh-prices/") return handleRefreshPrices(request, env);
        if (path === "/api/admin/fetch-finmind-distribution") return handleFetchFinMindDistribution(request, env);
    return errorResponse("Not found", 404);
  },

  async scheduled(event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    // 週六（TDCC 週資料上傳後）只預熱；平日晚間先更新股價與代碼表再預熱
    if (event.cron !== SATURDAY_PREWARM_CRON) {
      await handleFetchAndSavePrices(env);
      await getListedCodesSet(env, { refresh: true });
    }
    await prewarmCaches(env);
  }
,};
