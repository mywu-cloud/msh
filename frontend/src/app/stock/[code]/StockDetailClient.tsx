'use client'

import { useEffect, useState } from 'react'
import useSWR from 'swr'
import { AlertTriangle, TrendingUp, Users, BarChart2 } from 'lucide-react'
import { BackLink } from '@/components/BackLink'
import { HolderHeatmap } from '@/components/HolderHeatmap'
import { PriceSection } from '@/components/PriceSection'
import { ratioChange } from '@holder-groups'
import { holderTrend } from '@/lib/holderTrend'
import type { HolderKey, HolderTrend } from '@/lib/holderTrend'
import { shortDate } from '@/lib/price'
import { fetcher } from '@/lib/fetcher'
import { buildPoints, toBars } from '@/lib/kline'
import type { KlineResponse } from '@/lib/kline'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'https://msh-api.tw-mywu.workers.dev'

interface DistributionResponse {
  stock_code: string
  stock_name: string
  weeks_count: number
  latest_date: string
  data: WeekData[]
}

interface WeekData {
  date: string
  brackets: BracketRow[]
}

interface BracketRow {
  date: string
  bracket: string
  ratio: number
  holders: number
  shares: number
}

interface StockSummary {
  stock_code: string
  stock_name: string
  market: string
  industry: string
  total_holders: number
  latest_ratio: number | null
  price?: { close: number; change: number; change_pct: number; trade_date?: string } | null
  week_dates: string[]
  weekly_ratios: Array<{ date: string; big: number | null; upper?: number | null; mid: number | null; small: number | null }>
}

type View = 'price' | 'holders'

interface StockDetailClientProps {
  code: string
  /** 先顯示哪個頁籤：從大股東籌碼進來看籌碼，從其他網站進來看股價 */
  defaultView?: View
}

function formatDate(d: string): string {
  if (!d) return ''
  if (d.length === 8) return d.slice(0,4) + '/' + d.slice(4,6) + '/' + d.slice(6,8)
  return d
}

function formatRatio(v: number | null | undefined): string {
  return v == null ? '—' : v.toFixed(2) + '%'
}

const tone = (v: number | null | undefined) => (!v ? 'text-slate-600' : v > 0 ? 'text-red-600' : 'text-green-600')
const signed = (v: number | null | undefined) => (v == null ? '無資料' : (v > 0 ? '+' : '') + v.toFixed(2))
const arrow = (v: number | null | undefined) => (v == null ? '' : v > 0 ? '▲ ' : v < 0 ? '▼ ' : '─ ')

function TrendCard({ label, range, ratio, trend }: { label: string; range: string; ratio?: number | null; trend: HolderTrend }) {
  const { week, recent } = trend
  const box = !week ? 'bg-slate-50 border-slate-200' : week > 0 ? 'bg-red-50 border-red-200' : 'bg-green-50 border-green-200'
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="text-sm font-semibold text-slate-800">{label}</div>
      <div className="text-xs text-slate-500">持有 {range}</div>
      <div className="mt-2 text-xs text-slate-500">合計持股 <span className="text-lg font-bold text-slate-800">{formatRatio(ratio)}</span></div>
      <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
        本週增減
        <span className={`px-2 py-0.5 rounded-lg border text-sm font-bold ${box} ${tone(week)}`}>{arrow(week)}{signed(week)}</span>
      </div>
      <div className="text-xs text-slate-500 mt-1.5">近 6 週累計 <span className={`font-medium ${tone(recent)}`}>{signed(recent)}</span></div>
    </div>
  )
}

/** 張數範圍需與 backend/src/holder-groups.ts 一致 */
const TREND_CARDS: { key: HolderKey; label: string; range: string }[] = [
  { key: 'big', label: '大股東', range: '超過 400 張' },
  { key: 'upper', label: '中實戶', range: '超過 100～400 張' },
  { key: 'mid', label: '中股東', range: '超過 10～100 張' },
  { key: 'small', label: '小股東', range: '10 張以下' },
]

/** 記住使用者選的頁籤，換下一檔時不必重選；兩種入口分開記，只在本次瀏覽有效。 */
function useView(initial: View): [View, (v: View) => void] {
  const key = `msh-stock-view:${initial}`
  const [view, setView] = useState<View>(initial)
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(key)
      if (saved === 'price' || saved === 'holders') setView(saved)
    } catch { /* 無法使用 sessionStorage 時用預設頁籤 */ }
  }, [key])
  return [view, v => { setView(v); try { sessionStorage.setItem(key, v) } catch { /* 同上 */ } }]
}

export function StockDetailClient({ code, defaultView = 'holders' }: StockDetailClientProps) {
  const [view, setView] = useView(defaultView)
  const opts = { revalidateOnFocus: false, shouldRetryOnError: false }
  const { data: dist, isLoading: distLoading } = useSWR<DistributionResponse>(`${API_BASE}/api/distribution/${code}`, fetcher, opts)
  const { data: summary, isLoading: summaryLoading } = useSWR<StockSummary>(`${API_BASE}/api/stock/${code}`, fetcher, opts)
  const { data: kline, error: klineError, isLoading: klineLoading } = useSWR<KlineResponse>(`${API_BASE}/api/kline/${code}`, fetcher, opts)

  const holdersLoading = distLoading || summaryLoading
  const stockName = summary?.stock_name || dist?.stock_name || ''
  const latestDate = dist?.data?.[0]?.date || ''

  // 標題價格取較新的一份：每日收盤價排程，或 K 線最後一日
  const last = kline?.rows?.length ? buildPoints(toBars(kline.rows.slice(-2)), 'D').pop() : undefined
  const listed = summary?.price
  const price = last && last.change != null && last.changePct != null && (!listed || last.date > (listed.trade_date || ''))
    ? { close: last.close, change: last.change, change_pct: last.changePct, trade_date: last.date }
    : listed

  const trends = Object.fromEntries(
    TREND_CARDS.map(c => [c.key, holderTrend(summary?.weekly_ratios || [], summary?.week_dates || [], c.key)])
  ) as Record<HolderKey, HolderTrend>
  const latestRatios = summary?.weekly_ratios?.[summary.weekly_ratios.length - 1]
  const hasHolders = !!dist?.data?.length

  const tabs: { key: View; label: string; summary: React.ReactNode }[] = [
    {
      key: 'price', label: '股價走勢',
      summary: price
        ? <>收盤 <b className="text-slate-800">{price.close.toFixed(2)}</b> <span className={tone(price.change)}>{arrow(price.change)}{Math.abs(price.change_pct).toFixed(2)}%</span></>
        : klineLoading ? '載入中...' : '無資料',
    },
    {
      key: 'holders', label: '大股東籌碼',
      summary: hasHolders && latestRatios
        ? <>持股 <b className="text-slate-800">{formatRatio(latestRatios.big)}</b> <span className="whitespace-nowrap sm:ml-2">本週 <span className={tone(trends.big.week)}>{arrow(trends.big.week)}{signed(trends.big.week)}</span></span></>
        : holdersLoading ? '載入中...' : '無資料',
    },
  ]

  return (
    <div className="max-w-5xl mx-auto sm:px-4 py-2 sm:py-6 space-y-5">
      {/* Header */}
      <div className="flex items-start gap-3 flex-wrap">
        <BackLink className="mt-1" />
        <div className="flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-bold text-slate-800">
              <span>{code}</span>
              {stockName && <span className="ml-2 text-lg font-normal text-slate-600">{stockName}</span>}
            </h1>
            {summary?.industry && (
              <span className="text-xs px-2 py-1 rounded-full bg-primary-50 text-primary-700 border border-primary-200">{summary.industry}</span>
            )}
            {summary?.market && (
              <span className="text-xs px-2 py-1 rounded-full bg-slate-100 text-slate-600">{summary.market === 'twse' ? '上市' : summary.market === 'tpex' ? '上櫃' : summary.market}</span>
            )}
          </div>
          {latestDate && <p className="text-xs text-slate-400 mt-1">籌碼資料：{formatDate(latestDate)} · 共 {dist?.weeks_count} 週</p>}
        </div>
        {/* Price box */}
        {price && (
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 text-right min-w-[120px]">
            <div className="text-2xl font-bold text-slate-800">{price.close.toFixed(2)}</div>
            <div className={`text-sm font-medium ${price.change > 0 ? 'text-red-600' : price.change < 0 ? 'text-green-600' : 'text-slate-500'}`}>
              {price.change > 0 ? '+' : ''}{price.change.toFixed(2)} ({price.change > 0 ? '+' : ''}{price.change_pct.toFixed(2)}%)
            </div>
            <div className="text-xs text-slate-400 mt-0.5">{price.trade_date ? formatDate(price.trade_date) + ' ' : ''}收盤價</div>
          </div>
        )}
      </div>

      {/* 頁籤本身帶摘要，不必切換或往下捲就能看到大股東增減 */}
      <div role="tablist" aria-label="個股資料" className="grid grid-cols-2 gap-2 sm:gap-3">
        {tabs.map(t => {
          const on = t.key === view
          return (
            <button
              key={t.key} type="button" role="tab" id={`tab-${t.key}`} aria-selected={on} aria-controls={`panel-${t.key}`}
              onClick={() => setView(t.key)}
              className={`text-left rounded-xl border-2 px-3 sm:px-4 py-2.5 bg-white transition-colors ${on ? 'border-primary-500' : 'border-slate-200 hover:border-slate-400'}`}
            >
              <span className={`block text-lg font-bold ${on ? 'text-primary-600' : 'text-slate-700'}`}>{t.label}</span>
              <span className="block text-xs sm:text-sm text-slate-500 mt-0.5">{t.summary}</span>
            </button>
          )
        })}
      </div>

      {view === 'price' && (
        <div role="tabpanel" id="panel-price" aria-labelledby="tab-price">
          <PriceSection data={kline} error={klineError} isLoading={klineLoading} />
        </div>
      )}

      {view === 'holders' && <div role="tabpanel" id="panel-holders" aria-labelledby="tab-holders" className="space-y-5">
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
        <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
          <Users className="w-5 h-5 text-primary-500" />大股東籌碼：誰在增加持股？
        </h2>
        <p className="text-sm text-slate-600 mt-1.5">
          依集保公司每週公布的股權分散表，把股東按持有張數分成四組，看各組合計持股占全部股數的比率怎麼變。
          <b className="text-slate-800">大股東比率上升，代表股票往大戶集中；下降代表分散到較小的股東。</b>
        </p>
      </div>

      {!hasHolders && (
        <div className="flex items-center justify-center gap-2 py-10 text-slate-500 text-sm">
          {holdersLoading ? '大股東籌碼載入中...' : <><AlertTriangle className="w-4 h-4" />目前沒有 {code} 的大股東持股資料</>}
        </div>
      )}

      {/* Summary Cards */}
      {summary && (
        <>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {TREND_CARDS.map(c => (
            <TrendCard key={c.key} label={c.label} range={c.range} ratio={latestRatios?.[c.key]} trend={trends[c.key]} />
          ))}
        </div>
        <p className="text-xs text-slate-500 !mt-3">
          總股東人數 <b className="text-slate-700">{summary.total_holders.toLocaleString()}</b> 人。
          增減單位為百分點：本週是 {shortDate(summary.week_dates?.[summary.week_dates.length - 1] || '')} 與前一週相比，不是買賣張數。1 張 = 1,000 股。僅供參考，不構成投資建議。
        </p>
        </>
      )}

      {/* Holder Distribution Heatmap */}
      {dist && dist.data?.length > 0 && <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-700 mb-4 flex items-center gap-1.5">
          <BarChart2 className="w-4 h-4 text-primary-500" />
          持股分布趨勢（各級距持股比率）
        </h2>
        <HolderHeatmap
          data={dist.data}
          stockCode={dist.stock_code}
          stockName={stockName}
        />
      </div>}

      {/* Big Holder Ratio Trend */}
      {summary && summary.weekly_ratios && summary.weekly_ratios.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-primary-500" />
            大股東持有比率週變化
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="text-left px-3 py-2 text-slate-600 font-medium">日期</th>
                  <th className="text-center px-3 py-2 text-slate-600 font-medium">大股東%</th>
                  <th className="text-center px-3 py-2 text-slate-600 font-medium">中實戶%</th>
                  <th className="text-center px-3 py-2 text-slate-600 font-medium">中股東%</th>
                  <th className="text-center px-3 py-2 text-slate-600 font-medium">小股東%</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...summary.weekly_ratios].reverse().map((r, i, arr) => {
                  const prev = arr[i + 1]
                  const bigDiff = prev ? ratioChange(r.big, prev.big) : null
                  return (
                    <tr key={r.date} className="hover:bg-slate-50">
                      <td className="px-3 py-2 text-slate-600 font-medium">{formatDate(r.date)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className="font-bold text-slate-800">{formatRatio(r.big)}</span>
                        {bigDiff !== null && bigDiff !== 0 && (
                          <span className={`ml-1.5 text-xs ${bigDiff > 0 ? 'text-red-600' : 'text-green-600'}`}>
                            ({bigDiff > 0 ? '+' : ''}{bigDiff.toFixed(2)})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center text-slate-600">{formatRatio(r.upper)}</td>
                      <td className="px-3 py-2 text-center text-slate-600">{formatRatio(r.mid)}</td>
                      <td className="px-3 py-2 text-center text-slate-600">{formatRatio(r.small)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </div>}
    </div>
  )
}
