/**
 * 個股日 K 線（開高低收量），供個股頁的 K 線圖與股價表使用。
 *
 * 兩個來源都存在 D1：官方開放資料每日累積（official-kline.ts），之前的歷史由 FinMind 一次匯入（kline-history.ts）。
 * 股價依分割、面額變更、減資調整（adjustSplits），除權息不還原。
 */

/** [日期 YYYYMMDD, 開, 高, 低, 收, 成交股數] */
export type KlineTuple = [string, number, number, number, number, number];

/** 多一欄當日漲跌的比較基準（參考價 = 收盤 − 漲跌）；來源沒有漲跌時為 null */
export type PricedTuple = [string, number, number, number, number, number, number | null];

export interface Split { date: string; factor: number }

export interface FinMindPriceRow {
  date: string; open: number; max: number; min: number; close: number; Trading_Volume: number; spread?: number;
}

export const KLINE_YEARS = 3;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const TW = 8 * HOUR;
const round2 = (v: number) => Math.round(v * 100) / 100;
/** 台灣日期 YYYYMMDD */
export const taipeiDate = (now: number) => new Date(now + TW).toISOString().slice(0, 10).replace(/-/g, "");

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
