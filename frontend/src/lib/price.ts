export interface PriceInfo {
  close: number
  change: number
  change_pct: number
  /** 該股最近一次有成交的日期（YYYYMMDD） */
  trade_date?: string
}

export type PriceMap = Record<string, PriceInfo>

interface PricedRow { stock_code: string; price?: PriceInfo | null }

export function priceOf(row: PricedRow, priceMap: PriceMap): PriceInfo | null {
  return priceMap[row.stock_code] || row.price || null
}

/**
 * 這份清單的股價日期：取清單內最新的一天，而不是全市場最新的一天。
 * 上市、上櫃可能一邊已更新、一邊還沒，標題必須反映畫面上實際的資料。
 */
export function latestPriceDate(rows: PricedRow[], priceMap: PriceMap): string {
  return rows.reduce((max, r) => {
    const d = priceOf(r, priceMap)?.trade_date || ''
    return d > max ? d : max
  }, '')
}

/** 價格早於清單日期（例如當天沒有成交、暫停交易）。 */
export function isStale(price: PriceInfo | null | undefined, listDate: string): boolean {
  return !!price?.trade_date && !!listDate && price.trade_date < listDate
}

/** YYYYMMDD 或 YYYY-MM-DD 轉 MM/DD；其他格式回傳空字串。 */
export function shortDate(d: string): string {
  const s = d.replace(/-/g, '')
  return s.length === 8 ? s.slice(4, 6) + '/' + s.slice(6, 8) : ''
}
