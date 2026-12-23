/**
 * 個股日 K 線（開高低收量），供個股頁的 K 線圖與股價表使用。
 *
 * 官方開放資料（official-kline.ts）優先；它只從啟用日開始累積，之前的歷史由 FinMind 補上。
 * FinMind 每檔整包存成一筆 KV，因為個股頁只會整包讀取。
 * 股價依分割、面額變更、減資調整（adjustSplits），除權息不還原。
 */

/** [日期 YYYYMMDD, 開, 高, 低, 收, 成交股數] */
export type KlineTuple = [string, number, number, number, number, number];

/** 多一欄當日漲跌的比較基準（參考價 = 收盤 − 漲跌）；來源沒有漲跌時為 null */
export type PricedTuple = [string, number, number, number, number, number, number | null];

export interface Split { date: string; factor: number }

export interface KlineEntry {
  fetched_at: number; // epoch ms
  rows: PricedTuple[];
}

export interface FinMindPriceRow {
  date: string; open: number; max: number; min: number; close: number; Trading_Volume: number; spread?: number;
}

export const KLINE_YEARS = 3;
export const KLINE_KV_TTL = 14 * 86400;
export const klineKey = (code: string) => `kline:v2:${code}`;

const HOUR = 3600000;
const DAY = 24 * HOUR;
const TW = 8 * HOUR;
/** FinMind 約在交易日 17:30 更新 */
const PUBLISH = 17.5 * HOUR;
/** 過了更新時間仍沒有新資料（休市、延遲）時，每小時重試，6 小時後視為休市 */
const RETRY_EVERY = HOUR;
const GIVE_UP_AFTER = 6 * HOUR;

const round2 = (v: number) => Math.round(v * 100) / 100;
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
export function toTuples(data: FinMindPriceRow[]): PricedTuple[] {
  return data
    .filter(d => d.open > 0 && d.max > 0 && d.min > 0 && d.close > 0)
    .map((d): PricedTuple => [
      d.date.replace(/-/g, ""), d.open, d.max, d.min, d.close, d.Trading_Volume,
      typeof d.spread === "number" ? round2(d.close - d.spread) : null,
    ])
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

/** 同一天以官方資料為準。 */
export function mergeRows(history: PricedTuple[], official: PricedTuple[]): PricedTuple[] {
  const byDate = new Map(history.map(r => [r[0], r]));
  for (const r of official) byDate.set(r[0], r);
  return [...byDate.values()].sort((a, b) => a[0].localeCompare(b[0]));
}

const toUtc = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));

/** 兩個交易日之間（不含頭尾）的平日數 */
function weekdaysBetween(a: string, b: string): number {
  let n = 0;
  for (let t = toUtc(a) + DAY; t < toUtc(b); t += DAY) if (![0, 6].includes(new Date(t).getUTCDay())) n++;
  return n;
}

/** 一般漲跌幅上限為 10%，超過才可能是股本變動 */
const SPLIT_MIN_MOVE = 0.12;
/** 分割、面額變更、減資都會停止買賣數日；除權息不會 */
const SPLIT_MIN_HALT = 2;

/** 面額變更與分割常見的倍數 */
const COMMON_RATIOS = [2, 3, 4, 5, 10, 20, 25, 50, 100].flatMap(k => [k, 1 / k]);

/** 恢復買賣日的漲跌有時記為 0（例如國巨 2025/08/25），此時參考價等於收盤價，含有當天的漲跌；改取最接近的常見倍數。 */
function snapRatio(factor: number): number {
  const best = COMMON_RATIOS.reduce((a, b) => (Math.abs(Math.log(b / factor)) < Math.abs(Math.log(a / factor)) ? b : a));
  return Math.abs(best / factor - 1) <= SPLIT_MIN_MOVE ? best : factor;
}

/**
 * 分割、面額變更、減資：恢復買賣日的參考價與停止買賣前收盤價差距很大，且中間停止買賣。
 * 之前的股價乘上 參考價 ÷ 前收盤，成交量除以同一倍數。
 */
export function adjustSplits(rows: PricedTuple[]): { rows: KlineTuple[]; splits: Split[] } {
  const splits: Split[] = [];
  const out: KlineTuple[] = new Array(rows.length);
  let f = 1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const [date, o, h, l, c, v, ref] = rows[i];
    out[i] = f === 1 ? [date, o, h, l, c, v]
      : [date, round2(o * f), round2(h * f), round2(l * f), round2(c * f), Math.round(v / f)];
    const prev = rows[i - 1];
    if (!prev || !ref) continue;
    const raw = ref / prev[4];
    if (Math.abs(raw - 1) > SPLIT_MIN_MOVE && weekdaysBetween(prev[0], date) >= SPLIT_MIN_HALT) {
      const factor = ref === c ? snapRatio(raw) : raw;
      f *= factor;
      splits.unshift({ date, factor: Math.round(factor * 10000) / 10000 });
    }
  }
  return { rows: out, splits };
}
