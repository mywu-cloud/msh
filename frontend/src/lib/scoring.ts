// 「起漲潛力」基礎籌碼分數。變更公式時，請同步更新 README 與頁面上的「評分說明」。

/**
 * 計分版本，隨快照存檔；需與後端 SCORE_VERSION 一致。
 *   1 = 舊制：大股東 >100 張、連增週數無上限
 *   2 = 新制：大股東 >400 張、只看近 6 週，持股比不加分
 * 不同版本的分數不可互相比較。
 */
export const SCORE_VERSION = 2

export interface ScorableRow {
  week_changes: Record<string, number | null>
  total_change: number
  latest_change: number | null
  latest_ratio: number | null
}

/** 計分只看最近 6 週；更早的變動不再加分。 */
export const SCORE_WEEKS = 6
/** 單週增幅達此值（百分點）才算「增持週」，濾掉微小變動。 */
export const MIN_UP_WEEK_CHANGE = 0.05
/** 單一週占 6 週增持量超過此比例，視為單週暴衝，累計分減半。 */
export const MAX_SINGLE_WEEK_SHARE = 0.7

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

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

/** 最近幾週（預設 6 週）有資料的週變動；無資料（null）的週略過，不當成 0 以外的值。 */
function recentChanges(row: Pick<ScorableRow, 'week_changes'>, weekDates: string[], weeks = SCORE_WEEKS): number[] {
  return weekDates.slice(-weeks).map(d => row.week_changes[d]).filter((v): v is number => v != null)
}

/** 最近幾週（預設 6 週）累計變動（百分點）。 */
export function recentTotal(row: Pick<ScorableRow, 'week_changes'>, weekDates: string[], weeks = SCORE_WEEKS): number {
  return round2(recentChanges(row, weekDates, weeks).reduce((s, v) => s + v, 0))
}

export interface ScoreBreakdown {
  /** 6 週累計分，已套用淨增比與單週占比調整（0～40） */
  accumulation: number
  /** 增持週數分（0～30） */
  upWeeks: number
  /** 最新一週分（0～10） */
  latest: number
}

export function scoreBreakdown(row: ScorableRow, weekDates: string[]): ScoreBreakdown {
  const changes = recentChanges(row, weekDates)
  const net = recentTotal(row, weekDates)
  const gross = changes.reduce((s, v) => s + Math.abs(v), 0)
  const ups = changes.filter(v => v > 0)
  const upTotal = ups.reduce((s, v) => s + v, 0)

  let accumulation = 0
  if (net > 0) {
    accumulation = Math.min(net * 4, 40) * (net / gross) // 淨增比：來回進出會被打折
    if (Math.max(...ups) / upTotal > MAX_SINGLE_WEEK_SHARE) accumulation /= 2
  }
  return {
    accumulation,
    upWeeks: changes.filter(v => v >= MIN_UP_WEEK_CHANGE).length * 5,
    latest: Math.min(Math.max(row.latest_change ?? 0, 0) * 5, 10),
  }
}

/** 滿分 80 分：6 週累計 40 + 增持週數 30 + 最新一週 10。持股比只作為入選門檻，不加分。 */
export function scoreStock(row: ScorableRow, weekDates: string[]): number {
  const b = scoreBreakdown(row, weekDates)
  return Math.round((b.accumulation + b.upWeeks + b.latest) * 10) / 10
}

/** 入選條件：6 週累計 > 0 且最新持股比 > 10%。 */
export function isCandidate(row: ScorableRow, weekDates: string[]): boolean {
  return recentTotal(row, weekDates) > 0 && (row.latest_ratio ?? 0) > 10
}

export type SignalTone = 'up' | 'down' | 'warn'
export interface Signal { label: string; tone: SignalTone }

/** 「大股東持續買進」：連增 >= 3 週且近 6 週累計 > 2 個百分點。期間與計分一致，避免舊的單次跳升被當成持續買進。 */
export function isSustainedBuying(row: ScorableRow, weekDates: string[]): boolean {
  return countStreak(row, weekDates) >= 3 && recentTotal(row, weekDates) > 2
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
