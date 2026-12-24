/**
 * 「起漲潛力」的篩選與排名。網頁與每週自動儲存（scripts/save-screener.ts）共用，
 * 條件只在這裡修改，兩邊名單才會一致。
 */
import { isCandidate, recentTotal, scoreStock, SCORE_VERSION } from './scoring'

export const TOP_COUNT = 20

export interface ScreenerRow {
  stock_code: string
  stock_name?: string
  industry?: string
  week_changes: Record<string, number | null>
  total_change: number
  latest_change: number | null
  latest_ratio: number | null
  price?: { close: number; change_pct: number } | null
  capital_reduction_suspected?: boolean
}

// 篩選邏輯：排除無產業別、ETF、存託憑證、創新板股票、已下市、特別股。
// 特別股/權證以證券代碼格式（4位數字+英文字母）判斷；創新板股票除產業別欄位外，另以名稱結尾「-創」或「-KY創」輔助判斷，
// 因部分創新板個股的產業別欄位仍為原產業分類、未標示為「創新板股票」，故需以名稱後綴補強排除；一般股票名稱極少以「-創」或「-KY創」結尾，誤判風險低。
const EXCLUDED_INDUSTRIES = ['ETF', '存託憑證', '存托憑證', '創新板股票', '創新版', '已下市', '特別股']

export function shouldInclude(r: { stock_code: string; stock_name?: string; industry?: string; capital_reduction_suspected?: boolean }): boolean {
  const industry = r.industry || ''
  const name = r.stock_name || ''
  if (!industry.trim() || EXCLUDED_INDUSTRIES.includes(industry)) return false
  if (name.endsWith('-創') || name.endsWith('-KY創')) return false
  if (/^\d{4}[A-Z]/.test(r.stock_code || '')) return false
  return !r.capital_reduction_suspected
}

const byScore = (a: { score: number; recent_change: number }, b: { score: number; recent_change: number }) =>
  b.score - a.score || b.recent_change - a.recent_change

/** 產業與持有% 篩選後的統計與評分母體 */
export function filterPool<T extends ScreenerRow>(rows: T[], filter: { industry: string; minRatio: number; maxRatio: number }): T[] {
  return rows.filter(r => shouldInclude(r) && (filter.industry === '' || r.industry === filter.industry) &&
    r.latest_ratio !== null && r.latest_ratio >= filter.minRatio && r.latest_ratio <= filter.maxRatio)
}

/** 入選標的依籌碼分數排序（尚未取前 20 檔，未含技術加分） */
export function scorePool<T extends ScreenerRow>(pool: T[], weekDates: string[]): (T & { score: number; recent_change: number })[] {
  return pool.filter(r => isCandidate(r, weekDates))
    .map(r => ({ ...r, score: scoreStock(r, weekDates), recent_change: recentTotal(r, weekDates) }))
    .sort(byScore)
}

/** 加上技術加分後取前 20 檔 */
export function topRows<T extends ScreenerRow & { score: number; recent_change: number }, B extends object>(
  scored: T[], bonusOf: (row: T) => { bonus: number; extra: B },
): (T & B)[] {
  return scored.map(r => {
    const { bonus, extra } = bonusOf(r)
    return { ...r, score: Math.round((r.score + bonus) * 10) / 10, ...extra }
  }).sort(byScore).slice(0, TOP_COUNT)
}

/** POST /api/screener-snapshot 的內容 */
export function buildSnapshot(
  rows: (ScreenerRow & { score: number; recent_change: number })[], date: string, market: string,
  priceMap: Record<string, { close: number; change_pct: number } | undefined>,
) {
  return {
    snapshot_date: date, market, score_version: SCORE_VERSION,
    stocks: rows.map(r => {
      const price = priceMap[r.stock_code] || r.price
      return {
        stock_code: r.stock_code, stock_name: r.stock_name, industry: r.industry,
        score: r.score, total_change: r.recent_change, latest_ratio: r.latest_ratio,
        latest_change: r.latest_change, close_price: price?.close, change_pct: price?.change_pct,
      }
    }),
  }
}
