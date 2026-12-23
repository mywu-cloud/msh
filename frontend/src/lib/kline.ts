/** 個股 K 線：週期彙整與技術指標。指標一律用畫面所選週期的 K 棒計算。 */

export type KlineTuple = [string, number, number, number, number, number]

export interface KlineResponse {
  stock_code: string
  /** 官方開放資料的起始日；之前的歷史來自 FinMind。尚未累積時為 null */
  official_from: string | null
  /** 分割、面額變更、減資的恢復買賣日；rows 中該日之前的價量已調整 */
  splits: Array<{ date: string; factor: number }>
  /** 歷史尚未匯入：rows 只有最近幾天，不足以畫圖或計算指標 */
  pending?: boolean
  rows: KlineTuple[]
}

export interface Bar {
  /** 該週期最後一個交易日（YYYYMMDD） */
  date: string
  open: number
  high: number
  low: number
  close: number
  /** 成交股數 */
  volume: number
}

export type Period = 'D' | 'W' | 'M'

export const toBars = (rows: KlineTuple[]): Bar[] =>
  rows.map(([date, open, high, low, close, volume]) => ({ date, open, high, low, close, volume }))

/** 同一週的識別值：該週週一的日期 */
function weekKey(d: string): string {
  const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)))
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7))
  return t.toISOString().slice(0, 10)
}

export function aggregate(bars: Bar[], period: Period): Bar[] {
  if (period === 'D') return bars
  const keyOf = period === 'W' ? weekKey : (d: string) => d.slice(0, 6)
  const out: Bar[] = []
  let key = ''
  for (const b of bars) {
    const k = keyOf(b.date)
    const cur = out[out.length - 1]
    if (cur && k === key) {
      cur.high = Math.max(cur.high, b.high)
      cur.low = Math.min(cur.low, b.low)
      cur.close = b.close
      cur.volume += b.volume
      cur.date = b.date
    } else {
      out.push({ ...b })
      key = k
    }
  }
  return out
}

/** 移動平均；根數不足時為 null */
export function calcMA(bars: Bar[], n: number): Array<number | null> {
  let sum = 0
  return bars.map((b, i) => {
    sum += b.close
    if (i >= n) sum -= bars[i - n].close
    return i >= n - 1 ? sum / n : null
  })
}

/** KD (9,3,3)，初始值 50 */
export function calcKD(bars: Bar[], n = 9): Array<{ k: number; d: number }> {
  let k = 50, d = 50
  return bars.map((b, i) => {
    const win = bars.slice(Math.max(0, i - n + 1), i + 1)
    const hi = Math.max(...win.map(w => w.high))
    const lo = Math.min(...win.map(w => w.low))
    const rsv = hi > lo ? ((b.close - lo) / (hi - lo)) * 100 : 50
    k = (k * 2 + rsv) / 3
    d = (d * 2 + k) / 3
    return { k, d }
  })
}

/** MACD (12,26,9)；柱狀圖 = DIF − MACD（不乘 2） */
export function calcMACD(bars: Bar[]): Array<{ dif: number; macd: number; hist: number }> {
  let e12 = 0, e26 = 0, macd = 0
  return bars.map((b, i) => {
    e12 = i ? e12 + (b.close - e12) * (2 / 13) : b.close
    e26 = i ? e26 + (b.close - e26) * (2 / 27) : b.close
    const dif = e12 - e26
    macd = i ? macd + (dif - macd) * (2 / 10) : dif
    return { dif, macd, hist: dif - macd }
  })
}

export const MA_PERIODS = [5, 20, 60] as const

export interface Point extends Bar {
  change: number | null
  changePct: number | null
  ma: Array<number | null>
  k: number
  d: number
  dif: number
  macd: number
  hist: number
}

export function buildPoints(daily: Bar[], period: Period): Point[] {
  const bars = aggregate(daily, period)
  const mas = MA_PERIODS.map(n => calcMA(bars, n))
  const kd = calcKD(bars)
  const macd = calcMACD(bars)
  return bars.map((b, i) => {
    const prev = bars[i - 1]?.close
    return {
      ...b, ...kd[i], ...macd[i],
      ma: mas.map(m => m[i]),
      change: prev ? b.close - prev : null,
      changePct: prev ? ((b.close - prev) / prev) * 100 : null,
    }
  })
}

/** 網址帶入的股票代號；格式不符回傳 null */
export function parseCode(raw: string | null | undefined): string | null {
  const code = (raw || '').trim().toUpperCase()
  return /^[0-9A-Z]{4,8}$/.test(code) ? code : null
}

export const isoDate = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
export const slashDate = (d: string) => `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6, 8)}`

/** 成交股數 → 張 */
export function formatLots(shares: number): string {
  const lots = shares / 1000
  return lots.toLocaleString('en-US', { maximumFractionDigits: lots > 0 && lots < 10 ? 1 : 0 })
}
