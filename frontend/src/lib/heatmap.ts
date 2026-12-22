import { isCandidate, recentTotal, scoreStock } from './scoring'
import type { ScorableRow } from './scoring'

/** 熱力圖強調的近期週數：分隔線位置與預設排序都用這個值。 */
export const HEATMAP_RECENT_WEEKS = 3
export const HEATMAP_ROWS = 30

export type HeatmapSort = 'recent' | 'total' | 'score'

export type HeatRow<T> = T & { recent: number; score: number }

/** 依所選方式排序並取前 30 檔；同值時以近 3 週累計決定。評分排序沿用「起漲潛力」的入選條件。 */
export function heatmapRows<T extends ScorableRow>(rows: T[], weekDates: string[], sort: HeatmapSort): HeatRow<T>[] {
  const key = (r: HeatRow<T>) => (sort === 'recent' ? r.recent : sort === 'total' ? r.total_change : r.score)
  return rows
    .filter(r => sort !== 'score' || isCandidate(r, weekDates))
    .map(r => ({ ...r, recent: recentTotal(r, weekDates, HEATMAP_RECENT_WEEKS), score: scoreStock(r, weekDates) }))
    .sort((a, b) => key(b) - key(a) || b.recent - a.recent)
    .slice(0, HEATMAP_ROWS)
}

/** 色階 0～4：變動越大越醒目；小於 0.05 個百分點視為持平。樣式在 globals.css 的 .heat-*。 */
export function heatLevel(v: number): 0 | 1 | 2 | 3 | 4 {
  const a = Math.abs(v)
  return a >= 2 ? 4 : a >= 1 ? 3 : a >= 0.5 ? 2 : a >= 0.05 ? 1 : 0
}

export function heatClass(v: number | null | undefined): string {
  if (v == null) return 'heat-none'
  const level = heatLevel(v)
  return level === 0 ? 'heat-flat' : `heat-${v > 0 ? 'up' : 'down'}-${level}`
}

/** 無資料為「—」，持平為「·」，其餘取一位小數（不會出現 +0.0 或 -0.0）。 */
export function heatText(v: number | null | undefined): string {
  if (v == null) return '—'
  return heatLevel(v) === 0 ? '·' : (v > 0 ? '+' : '-') + Math.max(Math.abs(v), 0.1).toFixed(1)
}
