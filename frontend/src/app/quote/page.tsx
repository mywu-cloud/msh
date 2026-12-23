'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { BackLink } from '@/components/BackLink'
import { parseCode } from '@/lib/kline'
import { StockDetailClient } from '../stock/[code]/StockDetailClient'

/** /quote/?code=2344：不需預先產生頁面，所以 ETF 與新上市股票也能開啟（供其他網站連結）。 */
function Quote() {
  const code = parseCode(useSearchParams().get('code'))
  if (code) return <StockDetailClient key={code} code={code} defaultView="price" />
  return (
    <div className="max-w-5xl mx-auto px-4 py-6">
      <BackLink />
      <p className="py-24 text-center text-sm text-slate-500">網址沒有有效的股票代號，例如 /quote/?code=2344</p>
    </div>
  )
}

export default function QuotePage() {
  return <Suspense fallback={null}><Quote /></Suspense>
}
