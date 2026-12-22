// 「起漲潛力」基礎籌碼分數。變更公式時，請同步更新 README 與頁面上的「評分說明」。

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
