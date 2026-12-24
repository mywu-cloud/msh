/**
 * 個股股價歷史（D1 kline_history）：官方開放資料開始累積之前的日子，由 FinMind 一次匯入。
 *
 * 每檔一列，rows 為 PricedTuple[] 的 JSON（3 年約 40 KB）。之後每天的新資料來自 official_kline，
 * 所以個股頁不需要再查 FinMind，不受其額度影響。查無資料的代號存空陣列，避免重複查詢。
 */
import type { PricedTuple } from "./kline";

export const CREATE_HISTORY_SQL = `
  CREATE TABLE IF NOT EXISTS kline_history (stock_code TEXT PRIMARY KEY, rows TEXT NOT NULL, fetched_at TEXT NOT NULL)`;

export const SELECT_HISTORY_SQL = "SELECT rows FROM kline_history WHERE stock_code = ?1";

/** ?1 = 代號，?2 = rows JSON，?3 = 台灣日期 YYYYMMDD。重新匯入得到空資料時，保留既有歷史。 */
export const SAVE_HISTORY_SQL = `
  INSERT INTO kline_history (stock_code, rows, fetched_at) VALUES (?1, ?2, ?3)
  ON CONFLICT(stock_code) DO UPDATE SET rows = excluded.rows, fetched_at = excluded.fetched_at WHERE excluded.rows != '[]'`;

/** 有官方行情、但歷史尚未匯入（或在 ?2 之前匯入）的股票，附最近一個月的行情供排序。?1 = 起始月份 */
export const PENDING_SQL = `
  SELECT o.stock_code, o.month, o.rows FROM official_kline o
  LEFT JOIN kline_history h ON h.stock_code = o.stock_code
  WHERE o.month >= ?1 AND (h.stock_code IS NULL OR h.fetched_at < ?2)`;

/** 依最近一日成交金額由大到小，先匯入較常被查看的股票。 */
export function sortPending(rows: Array<{ stock_code: string; month: string; rows: string }>): string[] {
  const latest = new Map<string, { date: string; value: number }>();
  for (const r of rows) {
    const days = JSON.parse(r.rows) as Record<string, number[]>;
    const dd = Object.keys(days).sort().pop();
    if (!dd) continue;
    const date = r.month + dd;
    const cur = latest.get(r.stock_code);
    if (!cur || date > cur.date) latest.set(r.stock_code, { date, value: days[dd][3] * days[dd][4] });
  }
  return [...latest].sort((a, b) => b[1].value - a[1].value || a[0].localeCompare(b[0])).map(([code]) => code);
}

/** 匯入內容的檢查：已由匯入程式轉換好，只看頭尾格式，避免在 Worker 逐列解析。剛上市的股票只有一列。 */
const ROW = String.raw`\["20\d{6}",[\d.]+,[\d.]+,[\d.]+,[\d.]+,\d+,(?:null|-?[\d.]+)\]`;
const HISTORY_RE = new RegExp(`^\\[${ROW}(?:,\\[[\\s\\S]*\\])?\\]$`);

export function isHistoryJson(s: unknown): s is string {
  return typeof s === "string" && s.length < 500_000 && (s === "[]" || HISTORY_RE.test(s));
}

export const parseHistory = (s: string) => JSON.parse(s) as PricedTuple[];
