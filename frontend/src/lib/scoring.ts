// 「起漲潛力」基礎籌碼分數。變更公式時，請同步更新 README 與頁面上的「評分說明」。

/**
 * 計分版本，隨快照存檔；需與後端 SCORE_VERSION 一致。
 *   1 = 舊制：大股東 >100 張、連增週數無上限
 *   2 = 新制：大股東 >400 張、連增最多計 3 週
 * 不同版本的分數不可互相比較。
 */
export const SCORE_VERSION = 2

export interface ScorableRow {
  week_changes: Record<string, number | null>
  total_change: number
  latest_change: number | null
  latest_ratio: number | null
}

/** 連增週數最多計 3 週：連增更久不代表更有潛力，不再無上限加分。 */
export const MAX_SCORED_STREAK_WEEKS = 3

/** 由最新一週往回算的連續增持週數；遇到 0、負值或無資料（null）即中斷。 */
export function countStreak(row: Pick<ScorableRow, 'week_changes'>, weekDates: string[]): number {
  let streak = 0
  for (let i = weekDates.length - 1; i >= 0; i--) {
    const change = row.week_changes[weekDates[i]]
    if (change == null || change <= 0) break
    streak++
  }
  return streak
}

/** 連續增持得分：每週 5 分，最高 15 分。 */
export function streakScore(streak: number): number {
  return Math.min(streak, MAX_SCORED_STREAK_WEEKS) * 5
}

/** 滿分 80 分：累計 30 + 連增 15 + 最新一週 20 + 持股比 15。 */
export function scoreStock(row: ScorableRow, weekDates: string[]): number {
  let score = 0
  score += Math.min(row.total_change * 2, 30)
  score += streakScore(countStreak(row, weekDates))
  score += Math.min(Math.max(row.latest_change ?? 0, 0) * 3, 20)
  score += Math.min((row.latest_ratio ?? 0) * 0.2, 15)
  return Math.round(score * 10) / 10
}

export type SignalTone = 'up' | 'down' | 'warn'
export interface Signal { label: string; tone: SignalTone }

/** 「大股東持續買進」：連增 >= 3 週且 12 週累計 > 2 個百分點（row 需為 12 週資料）。 */
export function isSustainedBuying(row: ScorableRow, weekDates: string[]): boolean {
  return countStreak(row, weekDates) >= 3 && row.total_change > 2
}

export function getSignals(row: ScorableRow, weekDates: string[]): Signal[] {
  const signals: Signal[] = []
  const latest = row.latest_change
  if (isSustainedBuying(row, weekDates)) signals.push({ label: '大股東持續買進', tone: 'up' })
  if (latest != null && latest < -1) signals.push({ label: '大股東減持警示', tone: 'down' })
  if (latest != null && latest >= 1) signals.push({ label: '單週大增，留意漲幅已反映', tone: 'warn' })
  if (countStreak(row, weekDates) >= 8) signals.push({ label: '連增過久', tone: 'warn' })
  return signals
}
