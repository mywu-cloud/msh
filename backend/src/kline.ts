/**
 * 個股日 K 線（開高低收量），供個股頁的 K 線圖與股價表使用。
 *
 * 每檔股票的歷史整包存成一筆 KV：個股頁只會整包讀取，不需要逐日查詢；
 * 存 D1 則每檔要寫入數百列。資料為未還原股價。
 */

/** [日期 YYYYMMDD, 開, 高, 低, 收, 成交股數] */
export type KlineTuple = [string, number, number, number, number, number];

export interface KlineEntry {
  fetched_at: number; // epoch ms
  rows: KlineTuple[];
}

export interface FinMindPriceRow {
  date: string; open: number; max: number; min: number; close: number; Trading_Volume: number;
}

export const KLINE_YEARS = 3;
export const KLINE_KV_TTL = 14 * 86400;
export const klineKey = (code: string) => `kline:v1:${code}`;

const HOUR = 3600000;
const DAY = 24 * HOUR;
const TW = 8 * HOUR;
/** FinMind 約在交易日 17:30 更新 */
const PUBLISH = 17.5 * HOUR;
/** 過了更新時間仍沒有新資料（休市、延遲）時，每小時重試，6 小時後視為休市 */
const RETRY_EVERY = HOUR;
const GIVE_UP_AFTER = 6 * HOUR;

const ymd = (twMs: number) => new Date(twMs).toISOString().slice(0, 10).replace(/-/g, "");

/** 最近一次應已公布資料的時間；date 為該份資料的交易日（只排除週末，國定假日由重試規則處理）。 */
export function lastPublish(now: number): { at: number; date: string } {
  let midnight = Math.floor((now + TW) / DAY) * DAY; // 以台灣時間表示
  if (now + TW < midnight + PUBLISH) midnight -= DAY;
  while ([0, 6].includes(new Date(midnight).getUTCDay())) midnight -= DAY;
  return { at: midnight + PUBLISH - TW, date: ymd(midnight) };
}

export function isFresh(entry: KlineEntry, now: number): boolean {
  const pub = lastPublish(now);
  const last = entry.rows.length ? entry.rows[entry.rows.length - 1][0] : "";
  if (last >= pub.date) return true;
  if (entry.fetched_at >= pub.at + GIVE_UP_AFTER) return true;
  return now - entry.fetched_at < RETRY_EVERY && entry.fetched_at >= pub.at;
}

/** 去除沒有成交的日子（FinMind 以 0 表示），並依日期排序。 */
export function toTuples(data: FinMindPriceRow[]): KlineTuple[] {
  return data
    .filter(d => d.open > 0 && d.max > 0 && d.min > 0 && d.close > 0)
    .map((d): KlineTuple => [d.date.replace(/-/g, ""), d.open, d.max, d.min, d.close, d.Trading_Volume])
    .sort((a, b) => a[0].localeCompare(b[0]));
}

export function klineStartDate(now: number): string {
  const d = new Date(now + TW);
  d.setUTCFullYear(d.getUTCFullYear() - KLINE_YEARS);
  return d.toISOString().slice(0, 10);
}

interface Store {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts: { expirationTtl: number }): Promise<void>;
}

/**
 * 讀取快取；過期時重新抓取。抓取失敗但有舊資料時回傳舊資料（stale = true）。
 * 查無資料的代號同樣存檔，避免反覆消耗 API 額度。
 */
export async function loadKline(
  code: string, store: Store | undefined, fetchRows: (startDate: string) => Promise<FinMindPriceRow[]>, now: number,
): Promise<{ entry: KlineEntry; cache: "HIT" | "MISS"; stale: boolean }> {
  const raw = store ? await store.get(klineKey(code)) : null;
  const cached = raw ? JSON.parse(raw) as KlineEntry : null;
  if (cached && isFresh(cached, now)) return { entry: cached, cache: "HIT", stale: false };
  try {
    const entry: KlineEntry = { fetched_at: now, rows: toTuples(await fetchRows(klineStartDate(now))) };
    // 來源偶爾回傳空資料時，不覆蓋既有歷史
    if (!entry.rows.length && cached?.rows.length) return { entry: cached, cache: "HIT", stale: true };
    if (store) await store.put(klineKey(code), JSON.stringify(entry), { expirationTtl: KLINE_KV_TTL });
    return { entry, cache: "MISS", stale: false };
  } catch (e) {
    if (cached?.rows.length) {
      console.error(`kline ${code}: fetch failed, serving cached rows:`, e);
      return { entry: cached, cache: "HIT", stale: true };
    }
    throw e;
  }
}
