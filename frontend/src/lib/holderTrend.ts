import { ratioChange } from '@holder-groups'
import { recentTotal, SCORE_WEEKS } from './scoring'

export type HolderKey = 'big' | 'upper' | 'mid' | 'small'
export type WeeklyRatio = { date: string } & Partial<Record<HolderKey, number | null>>

export interface HolderTrend {
  /** 最新一週增減（百分點）；最新週或前一週無資料時為 null */
  week: number | null
  /** 近 6 週累計（百分點），與評分期間相同；6 週都無資料時為 null */
  recent: number | null
}

/** weekDates 為全市場的資料週（舊到新），以它對齊，避免個股缺週時把跨週差距當成單週。 */
export function holderTrend(ratios: WeeklyRatio[], weekDates: string[], key: HolderKey): HolderTrend {
  const byDate = new Map(ratios.map(r => [r.date, r[key]]))
  const week_changes = Object.fromEntries(
    weekDates.map((d, i) => [d, i === 0 ? null : ratioChange(byDate.get(d), byDate.get(weekDates[i - 1]))])
  )
  const hasRecent = weekDates.slice(-SCORE_WEEKS).some(d => week_changes[d] !== null)
  return {
    week: week_changes[weekDates[weekDates.length - 1]] ?? null,
    recent: hasRecent ? recentTotal({ week_changes }, weekDates) : null,
  }
}
