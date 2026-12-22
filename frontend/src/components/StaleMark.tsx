import { isStale, shortDate } from '@/lib/price'
import type { PriceInfo } from '@/lib/price'

/** 價格不是清單標題那一天時，在價格旁標出實際日期。 */
export function StaleMark({ price, listDate }: { price: PriceInfo | null | undefined; listDate: string }) {
  if (!price?.trade_date || !isStale(price, listDate)) return null
  return <span className="ml-1 text-amber-600 whitespace-nowrap" title="當天無成交或尚未更新，顯示最近一次的收盤價">({shortDate(price.trade_date)})</span>
}
