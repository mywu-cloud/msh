'use client'

import useSWR from 'swr'
import { ArrowLeft, AlertTriangle, TrendingUp, TrendingDown, Users, BarChart2, DollarSign, Building2, Activity } from 'lucide-react'
import Link from 'next/link'
import { HolderHeatmap } from '@/components/HolderHeatmap'
import { TechnicalCharts } from '@/components/TechnicalCharts'
import { ratioChange } from '@holder-groups'
import { holderTrend } from '@/lib/holderTrend'
import type { HolderKey, HolderTrend } from '@/lib/holderTrend'
import { shortDate } from '@/lib/price'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'https://msh-api.tw-mywu.workers.dev'
const fetcher = (url: string) => fetch(url).then(r => r.json())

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

interface TechnicalPoint {
  date: string
  close: number
  volume: number
  k: number
  d: number
  dif: number
  dea: number
  hist: number
}

interface TechnicalResponse {
  stock_code: string
  source: string
  latest: TechnicalPoint
  series: TechnicalPoint[]
}

interface StockDetailClientProps {
  code: string
}

function formatDate(d: string): string {
  if (!d) return ''
  if (d.length === 8) return d.slice(0,4) + '/' + d.slice(4,6) + '/' + d.slice(6,8)
  return d
}

function formatRatio(v: number | null | undefined): string {
  return v == null ? '—' : v.toFixed(2) + '%'
}

function TrendCard({ label, trend }: { label: string; trend: HolderTrend }) {
  const { week, recent } = trend
  const tone = (v: number | null) => (v == null || v === 0 ? 'text-slate-600' : v > 0 ? 'text-red-600' : 'text-green-600')
  const signed = (v: number | null) => (v == null ? '無資料' : (v > 0 ? '+' : '') + v.toFixed(2))
  const box = week == null || week === 0 ? 'bg-slate-50 border-slate-200' : week > 0 ? 'bg-red-50 border-red-200' : 'bg-green-50 border-green-200'
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="text-xs text-slate-500 mb-2">{label}</div>
      <div className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-sm font-bold ${box} ${tone(week)}`}>
        {week != null && <span>{week > 0 ? '▲' : week < 0 ? '▼' : '─'}</span>}
        <span>{signed(week)}</span>
      </div>
      <div className="text-xs text-slate-500 mt-2">近 6 週累計 <span className={`font-medium ${tone(recent)}`}>{signed(recent)}</span></div>
    </div>
  )
}

const TREND_CARDS: { key: HolderKey; label: string }[] = [
  { key: 'big', label: '大股東週增減' },
  { key: 'upper', label: '中實戶週增減' },
  { key: 'mid', label: '中股東週增減' },
  { key: 'small', label: '小股東週增減' },
]

export function StockDetailClient({ code }: StockDetailClientProps) {
  const { data: dist, error: distError, isLoading: distLoading } = useSWR<DistributionResponse>(
    `${API_BASE}/api/distribution/${code}`,
    fetcher, { revalidateOnFocus: false }
  )

  const { data: summary, isLoading: summaryLoading } = useSWR<StockSummary>(
    `${API_BASE}/api/stock/${code}`,
    fetcher, { revalidateOnFocus: false }
  )

  const { data: technical, error: technicalError, isLoading: technicalLoading } = useSWR<TechnicalResponse>(
    `${API_BASE}/api/technical/${code}`,
    fetcher, { revalidateOnFocus: false, shouldRetryOnError: false }
  )

  const isLoading = distLoading || summaryLoading

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-6">
        <div className="flex items-center justify-center py-24 text-slate-400 text-sm">
          <span className="animate-spin mr-2 text-xl">⟳</span>載入中...
        </div>
      </div>
    )
  }

  if (distError || !dist) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-6">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 mb-4">
          <ArrowLeft className="w-4 h-4" /> 返回首頁
        </Link>
        <div className="flex flex-col items-center justify-center py-24 text-slate-400 text-sm gap-2">
          <AlertTriangle className="w-6 h-6" />
          <span>找不到股票 {code} 的資料</span>
        </div>
      </div>
    )
  }

  const stockName = summary?.stock_name || dist.stock_name || ''
  const latestDate = dist.data?.[0]?.date || ''

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 space-y-5">
      {/* Header */}
      <div className="flex items-start gap-3 flex-wrap">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 mt-1">
          <ArrowLeft className="w-4 h-4" /> 返回
        </Link>
        <div className="flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-bold text-slate-800">
              <span>{dist.stock_code}</span>
              {stockName && <span className="ml-2 text-lg font-normal text-slate-600">{stockName}</span>}
            </h1>
            {summary?.industry && (
              <span className="text-xs px-2 py-1 rounded-full bg-primary-50 text-primary-700 border border-primary-200">{summary.industry}</span>
            )}
            {summary?.market && (
              <span className="text-xs px-2 py-1 rounded-full bg-slate-100 text-slate-600">{summary.market === 'twse' ? '上市' : summary.market === 'tpex' ? '上櫃' : summary.market}</span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1">最新資料：{formatDate(latestDate)} · 共 {dist.weeks_count} 週</p>
        </div>
        {/* Price box */}
        {summary?.price && (
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 text-right min-w-[120px]">
            <div className="text-2xl font-bold text-slate-800">{summary.price.close.toFixed(2)}</div>
            <div className={`text-sm font-medium ${summary.price.change > 0 ? 'text-red-600' : summary.price.change < 0 ? 'text-green-600' : 'text-slate-500'}`}>
              {summary.price.change > 0 ? '+' : ''}{summary.price.change.toFixed(2)} ({summary.price.change > 0 ? '+' : ''}{summary.price.change_pct.toFixed(2)}%)
            </div>
            <div className="text-xs text-slate-400 mt-0.5">{summary.price.trade_date ? formatDate(summary.price.trade_date) + ' ' : ''}收盤價</div>
          </div>
        )}
      </div>

      {/* Summary Cards */}
      {summary && (
        <>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {TREND_CARDS.map(c => (
            <TrendCard key={c.key} label={c.label} trend={holderTrend(summary.weekly_ratios || [], summary.week_dates || [], c.key)} />
          ))}
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex items-center gap-1.5 mb-2">
              <Users className="w-3.5 h-3.5 text-slate-400" />
              <span className="text-xs text-slate-500">總股東人數</span>
            </div>
            <div className="text-lg font-bold text-slate-800">{summary.total_holders.toLocaleString()}</div>
          </div>
        </div>
        <p className="text-xs text-slate-500 -mt-2">
          單位為百分點；大字為最新一週（{shortDate(summary.week_dates?.[summary.week_dates.length - 1] || '')}）與前一週相比，近 6 週累計與「起漲潛力」評分的期間相同。
        </p>
        </>
      )}

      {/* Holder Distribution Heatmap */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-700 mb-4 flex items-center gap-1.5">
          <BarChart2 className="w-4 h-4 text-primary-500" />
          持股分布趨勢（各級距持股比率）
        </h2>
        <HolderHeatmap
          data={dist.data}
          stockCode={dist.stock_code}
          stockName={stockName}
        />
      </div>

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

      {/* Technical Indicators (FinMind: volume / KD / MACD) */}
      {!technicalLoading && (
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-primary-500" />
            技術指標分析（日成交量 / KD / MACD）
          </h2>
          {technical && !(technical as unknown as { error?: string }).error && technical.latest ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
                <div className="bg-slate-50 rounded-lg p-3">
                  <div className="text-xs text-slate-500 mb-1">日成交量（股）</div>
                  <div className="text-base font-bold text-slate-800">{technical.latest.volume.toLocaleString()}</div>
                </div>
                <div className="bg-slate-50 rounded-lg p-3">
                  <div className="text-xs text-slate-500 mb-1">K值 / D值</div>
                  <div className="text-base font-bold text-slate-800">{technical.latest.k.toFixed(1)} / {technical.latest.d.toFixed(1)}</div>
                </div>
                <div className="bg-slate-50 rounded-lg p-3">
                  <div className="text-xs text-slate-500 mb-1">MACD（DIF / DEA / 柱狀圖）</div>
                  <div className="text-base font-bold text-slate-800">
                    {technical.latest.dif.toFixed(2)} / {technical.latest.dea.toFixed(2)} /{' '}
                    <span className={technical.latest.hist >= 0 ? 'text-red-600' : 'text-green-600'}>{technical.latest.hist.toFixed(2)}</span>
                  </div>
                </div>
              </div>
              <TechnicalCharts series={technical.series} />
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <th className="text-left px-3 py-2 text-slate-600 font-medium">日期</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">收盤</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">成交量</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">K</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">D</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">DIF</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">MACD</th>
                      <th className="text-center px-3 py-2 text-slate-600 font-medium">柱狀圖</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...technical.series].reverse().slice(0, 15).map(p => (
                      <tr key={p.date} className="hover:bg-slate-50">
                        <td className="px-3 py-2 text-slate-600 font-medium">{formatDate(p.date)}</td>
                        <td className="px-3 py-2 text-center text-slate-800">{p.close.toFixed(2)}</td>
                        <td className="px-3 py-2 text-center text-slate-600">{p.volume.toLocaleString()}</td>
                        <td className="px-3 py-2 text-center text-slate-600">{p.k.toFixed(1)}</td>
                        <td className="px-3 py-2 text-center text-slate-600">{p.d.toFixed(1)}</td>
                        <td className="px-3 py-2 text-center text-slate-600">{p.dif.toFixed(2)}</td>
                        <td className="px-3 py-2 text-center text-slate-600">{p.dea.toFixed(2)}</td>
                        <td className={`px-3 py-2 text-center ${p.hist >= 0 ? 'text-red-600' : 'text-green-600'}`}>{p.hist.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-slate-400 mt-2">資料來源：FinMind TaiwanStockPrice</p>
            </>
          ) : (
            <p className="text-xs text-slate-400 py-6 text-center">
              {(technical as unknown as { error?: string })?.error || '尚無技術指標資料（需於後端設定 FinMind API Token）'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
