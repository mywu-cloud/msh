/**
 * 上市 / 上櫃收盤價來源。
 *
 * 原則：交易日期一律取自資料本身，絕不用「今天」推測。
 * （曾因證交所 OpenAPI 隔日清晨才更新，前一天的股價被標成當天。）
 * 每個市場依序嘗試多個來源，取日期最新的一份；任何來源失敗都會留下原因，不靜默略過。
 */

export interface PriceInfo {
  close: number;
  change: number;
  change_pct: number;
}

export interface MarketPrices {
  date: string; // YYYYMMDD，取自來源資料
  prices: Map<string, PriceInfo>;
}

export interface MarketResult {
  date: string | null;
  source: string | null;
  prices: Map<string, PriceInfo>;
  errors: string[];
}

interface PriceSource {
  name: string;
  url: string;
  parse: (body: string) => MarketPrices;
}

const FETCH_TIMEOUT_MS = 20000;

/** 民國或西元日期（1151222、115/12/22、20261222、2026-12-22）轉 YYYYMMDD；無法辨識回傳 null。 */
export function parseTradeDate(raw: unknown): string | null {
  const s = String(raw ?? "").replace(/[^\d]/g, "");
  const iso = s.length === 8 ? s : s.length === 7 ? String(Number(s.slice(0, 3)) + 1911) + s.slice(3) : "";
  return /^20\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(iso) ? iso : null;
}

function toNumber(raw: unknown): number {
  return parseFloat(String(raw ?? "").replace(/[+,\s]/g, ""));
}

/** 無成交（--、空白）回傳 null；除權息等無法比較的漲跌視為 0。 */
export function toPrice(closeRaw: unknown, changeRaw: unknown): PriceInfo | null {
  const close = toNumber(closeRaw);
  if (!(close > 0)) return null;
  const parsed = toNumber(changeRaw);
  const change = Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
  const prev = close - change;
  return { close, change, change_pct: prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0 };
}

interface RawQuote { date: string | null; code: unknown; close: unknown; change: unknown }

/** 只收同一份資料中最新日期的列。 */
function collect(rows: RawQuote[]): MarketPrices {
  const date = rows.reduce<string>((m, r) => (r.date && r.date > m ? r.date : m), "");
  if (!date) throw new Error("資料中沒有可辨識的日期");
  const prices = new Map<string, PriceInfo>();
  for (const r of rows) {
    if (r.date !== date) continue;
    const code = String(r.code ?? "").trim();
    const price = code ? toPrice(r.close, r.change) : null;
    if (price) prices.set(code, price);
  }
  return { date, prices };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (ch === "," && !quoted) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(c => c.trim());
}

/** 證交所網站 STOCK_DAY_ALL（CSV，收盤後當天更新） */
export function parseTwseCsv(body: string): MarketPrices {
  const lines = body.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim());
  const header = splitCsvLine(lines[0] || "");
  const [d, c, p, g] = ["日期", "證券代號", "收盤價", "漲跌價差"].map(n => header.indexOf(n));
  if ([d, c, p, g].some(i => i < 0)) throw new Error("CSV 欄位不符");
  return collect(lines.slice(1).map(l => {
    const cells = splitCsvLine(l);
    return { date: parseTradeDate(cells[d]), code: cells[c], close: cells[p], change: cells[g] };
  }));
}

/** 證交所網站 MI_INDEX 每日收盤行情（JSON，漲跌方向在獨立欄位的 HTML 內） */
export function parseTwseMiIndex(body: string): MarketPrices {
  const json = JSON.parse(body) as { date?: string; tables?: Array<{ fields?: string[]; data?: string[][] }> };
  const table = (json.tables || []).find(t => t.fields?.includes("證券代號") && t.fields.includes("收盤價"));
  if (!table?.fields || !table.data) throw new Error("找不到每日收盤行情");
  const [c, p, s, g] = ["證券代號", "收盤價", "漲跌(+/-)", "漲跌價差"].map(n => table.fields!.indexOf(n));
  if ([c, p, s, g].some(i => i < 0)) throw new Error("欄位不符");
  const date = parseTradeDate(json.date);
  return collect(table.data.map(r => {
    const sign = String(r[s]).replace(/<[^>]*>/g, "").trim();
    return { date, code: r[c], close: r[p], change: (sign === "-" ? "-" : "") + r[g] };
  }));
}

function parseJsonRows(body: string): Array<Record<string, string>> {
  const rows = JSON.parse(body);
  if (!Array.isArray(rows)) throw new Error("格式不是陣列");
  return rows;
}

/** 證交所 OpenAPI（隔日清晨才更新，僅作備援） */
export function parseTwseOpenApi(body: string): MarketPrices {
  return collect(parseJsonRows(body).map(r => ({ date: parseTradeDate(r.Date), code: r.Code, close: r.ClosingPrice, change: r.Change })));
}

/** 櫃買中心 OpenAPI */
export function parseTpexOpenApi(body: string): MarketPrices {
  return collect(parseJsonRows(body).map(r => ({ date: parseTradeDate(r.Date), code: r.SecuritiesCompanyCode, close: r.Close, change: r.Change })));
}

export const TWSE_SOURCES: PriceSource[] = [
  { name: "twse-stock-day-all", url: "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=csv", parse: parseTwseCsv },
  { name: "twse-mi-index", url: "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=ALLBUT0999", parse: parseTwseMiIndex },
  { name: "twse-openapi", url: "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", parse: parseTwseOpenApi },
];

export const TPEX_SOURCES: PriceSource[] = [
  { name: "tpex-mainboard-quotes", url: "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes", parse: parseTpexOpenApi },
  { name: "tpex-daily-close", url: "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes", parse: parseTpexOpenApi },
];

/** 由 GitHub Actions 轉交的櫃買資料（櫃買中心會拒絕 Worker 連線），解析與檢查規則與直接抓取相同。 */
export async function loadRelayedTpex(body: string, today: string): Promise<MarketResult> {
  return loadMarketPrices([{ name: "tpex-relay", url: "", parse: parseTpexOpenApi }], MIN_ROWS.tpex, today, async () => body);
}

/** 轉交請求的金鑰，須與 .github/workflows/refresh-prices.yml 的算法一致。 */
export async function relayKey(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`msh-price-relay:${secret}`));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** 正常上市約 1,300 檔以上、上櫃約 1,000 檔；過少視為來源異常，避免用殘缺資料覆蓋。 */
export const MIN_ROWS = { twse: 800, tpex: 500 } as const;

export async function fetchBody(url: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; MSH-API/3.0)", "Cache-Control": "no-cache" }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // 失效的網址常轉到 HTML 頁面卻仍回傳 200，不可當成「沒有資料」
    if ((res.headers.get("content-type") || "").includes("text/html")) throw new Error("回傳 HTML 而非資料");
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** 依序嘗試各來源，拿到 today 的資料就停；否則採用日期最新的一份（假日、尚未更新時即為前一交易日）。 */
export async function loadMarketPrices(
  sources: PriceSource[], minRows: number, today: string,
  getBody: (url: string) => Promise<string> = fetchBody,
): Promise<MarketResult> {
  const best: MarketResult = { date: null, source: null, prices: new Map(), errors: [] };
  for (const src of sources) {
    try {
      const { date, prices } = src.parse(await getBody(src.url));
      if (date > today) throw new Error(`日期 ${date} 晚於今天`);
      if (prices.size < minRows) throw new Error(`只有 ${prices.size} 檔，低於 ${minRows}`);
      if (!best.date || date > best.date) Object.assign(best, { date, source: src.name, prices });
      if (date === today) break;
    } catch (e) {
      best.errors.push(`${src.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return best;
}

// ─── SQL ─────────────────────────────────────────────────────────────────────

/** ?1 = [[code, close, change, change_pct], ...] 的 JSON，?2 = 交易日。內容沒變的列不寫入，changes 即實際異動數。 */
export const UPSERT_PRICES_SQL = `
  INSERT INTO stock_prices (stock_code, trade_date, close, change, change_pct, updated_at)
  SELECT json_extract(value, '$[0]'), ?2, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), datetime('now')
  FROM json_each(?1) WHERE true
  ON CONFLICT(stock_code, trade_date) DO UPDATE SET
    close = excluded.close, change = excluded.change, change_pct = excluded.change_pct, updated_at = excluded.updated_at
  WHERE stock_prices.close IS NOT excluded.close OR stock_prices.change IS NOT excluded.change OR stock_prices.change_pct IS NOT excluded.change_pct`;

/** 當天兩個市場都沒有報價的代碼，不應有當天的列（清掉過去標錯日期的殘留）。?1 = 日期，?2 = 代碼 JSON 陣列。 */
export const DELETE_UNQUOTED_SQL = `
  DELETE FROM stock_prices WHERE trade_date = ?1 AND stock_code NOT IN (SELECT value FROM json_each(?2))`;

/** 每檔最近一次有成交的價格（SQLite 的 MAX 會帶出同一列的其他欄位）。 */
export const LATEST_PRICES_SQL = `
  SELECT stock_code, close, change, change_pct, MAX(trade_date) as trade_date FROM stock_prices WHERE close > 0 GROUP BY stock_code`;

/** 保留天數（日曆天），需能跨過農曆年假。 */
export const PRICE_RETENTION_DAYS = 21;

export function retentionCutoff(date: string): string {
  const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));
  return new Date(t - PRICE_RETENTION_DAYS * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
}
