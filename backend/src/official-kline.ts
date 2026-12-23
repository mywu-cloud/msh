/**
 * 官方日 K：由證交所、櫃買中心 OpenAPI 每日累積（政府資料開放授權條款第 1 版，data.gov.tw 11549、11370）。
 *
 * 只使用開放平臺授權的 OpenAPI。證交所網站的歷史查詢不在授權範圍內，且其使用條款禁止以程式擷取，請勿改用。
 * OpenAPI 只提供最新一個交易日，所以歷史從啟用當天開始累積。
 */
import type { PricedTuple } from "./kline";
import { parseTradeDate } from "./prices";

export const TWSE_OPENAPI = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";

/** 股票、特別股、ETF、REIT、ETN；不含權證與可轉債 */
const CODE_RE = /^(\d{4}[A-Z]?|0[0-2]\d{2,4}[A-Z]?)$/;

export interface OfficialDay { date: string; quotes: Map<string, PricedTuple> }

const FIELDS = {
  twse: { code: "Code", o: "OpeningPrice", h: "HighestPrice", l: "LowestPrice", c: "ClosingPrice", v: "TradeVolume", change: "Change" },
  // Average 只出現在 tpex_mainboard_daily_close_quotes；tpex_mainboard_quotes 的成交量不含盤後與零股，不可採用
  tpex: { code: "SecuritiesCompanyCode", o: "Open", h: "High", l: "Low", c: "Close", v: "TradingShares", change: "Change", must: "Average" },
} as const;

const num = (raw: unknown) => parseFloat(String(raw ?? "").replace(/[+,\s]/g, ""));

export function parseOfficial(market: "twse" | "tpex", body: string, minRows: number, today: string): OfficialDay {
  const rows = JSON.parse(body) as Array<Record<string, string>>;
  if (!Array.isArray(rows) || !rows.length) throw new Error("沒有資料");
  const f = FIELDS[market];
  const missing = ["Date", ...Object.values(f)].filter(k => !(k in rows[0]));
  if (missing.length) throw new Error(`缺少欄位 ${missing.join("、")}`);
  const date = rows.reduce((m, r) => { const d = parseTradeDate(r.Date) || ""; return d > m ? d : m; }, "");
  if (!date || date > today) throw new Error(`日期異常 ${date}`);
  const quotes: OfficialDay["quotes"] = new Map();
  for (const r of rows) {
    const code = String(r[f.code]).trim();
    if (!CODE_RE.test(code) || parseTradeDate(r.Date) !== date) continue;
    const [o, h, l, c, v] = [r[f.o], r[f.h], r[f.l], r[f.c], r[f.v]].map(num);
    if (![o, h, l, c, v].every(x => x > 0)) continue; // 沒有成交
    const change = num(r[f.change]);
    quotes.set(code, [date, o, h, l, c, v, Number.isFinite(change) ? Math.round((c - change) * 100) / 100 : null]);
  }
  if (quotes.size < minRows) throw new Error(`只有 ${quotes.size} 檔，低於 ${minRows}`);
  return { date, quotes };
}

// ─── D1 ──────────────────────────────────────────────────────────────────────
// 每檔每月一列，rows 為 {"22":[開,高,低,收,成交股數,參考價]}：每天每檔只寫一列，讀三年也只有 37 列。

export const CREATE_SQL = `
  CREATE TABLE IF NOT EXISTS official_kline (
    stock_code TEXT NOT NULL, month TEXT NOT NULL, rows TEXT NOT NULL, PRIMARY KEY (stock_code, month)
  ) WITHOUT ROWID`;

/** ?1 = {代號: {日: [...]}} 的 JSON，?2 = 月份。同一天重複寫入會覆蓋；內容相同則不寫入。 */
export const UPSERT_SQL = `
  INSERT INTO official_kline (stock_code, month, rows)
  SELECT key, ?2, value FROM json_each(?1) WHERE true
  ON CONFLICT(stock_code, month) DO UPDATE SET rows = json_patch(official_kline.rows, excluded.rows)
  WHERE json_patch(official_kline.rows, excluded.rows) IS NOT official_kline.rows`;

export const SELECT_SQL = "SELECT month, rows FROM official_kline WHERE stock_code = ?1 AND month >= ?2 ORDER BY month";

export function toPayload(day: OfficialDay): { payload: string; month: string } {
  const dd = day.date.slice(6);
  return {
    payload: JSON.stringify(Object.fromEntries([...day.quotes].map(([code, q]) => [code, { [dd]: q.slice(1) }]))),
    month: day.date.slice(0, 6),
  };
}

export function fromRows(rows: Array<{ month: string; rows: string }>): PricedTuple[] {
  return rows
    .flatMap(r => Object.entries(JSON.parse(r.rows) as Record<string, number[]>).map(([dd, v]) => [r.month + dd, ...v] as PricedTuple))
    .sort((a, b) => a[0].localeCompare(b[0]));
}
