'use client'

import dynamic from 'next/dynamic'
import { useMemo, useState } from 'react'
import { CandlestickChart } from 'lucide-react'
import { buildPoints, formatLots, slashDate, toBars } from '@/lib/kline'
import type { KlineResponse, Period } from '@/lib/kline'

// 圖表套件只在瀏覽器載入
const PriceChart = dynamic(() => import('./PriceChart').then(m => m.PriceChart), {
  ssr: false, loading: () => <div style={{ height: 640 }} />,
})

const PERIODS: Array<{ key: Period; label: string; visible: number }> = [
  { key: 'D', label: '日', visible: 120 },
  { key: 'W', label: '週', visible: 104 },
  { key: 'M', label: '月', visible: 40 },
]
const PAGE = 20

interface Props {
  data?: KlineResponse
  error?: unknown
  isLoading: boolean
}

const tone = (v: number | null) => (!v ? 'text-slate-600' : v > 0 ? 'text-red-600' : 'text-green-600')
const signed = (v: number | null, unit = '') => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + unit)

export function PriceSection({ data, error, isLoading }: Props) {
  const [period, setPeriod] = useState<Period>('D')
  const [shown, setShown] = useState(PAGE)
  const daily = useMemo(() => toBars(data?.rows || []), [data])
  const points = useMemo(() => buildPoints(daily, period), [daily, period])
  const active = PERIODS.find(p => p.key === period)!
  const rows = points.slice(-shown).reverse()
  const th = 'px-2 py-2 text-slate-600 font-medium text-right whitespace-nowrap'
  const td = 'px-2 py-2 text-right text-slate-700 whitespace-nowrap'

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-semibold text-slate-700 flex items-center gap-1.5">
          <CandlestickChart className="w-4 h-4 text-primary-500" />
          股價走勢與技術指標
        </h2>
        <div className="flex rounded-lg border border-slate-200 overflow-hidden" role="group" aria-label="K 線週期">
          {PERIODS.map(p => (
            <button
              key={p.key} type="button" aria-pressed={p.key === period}
              onClick={() => { setPeriod(p.key); setShown(PAGE) }}
              className={`px-4 py-1.5 text-sm ${p.key === period ? 'bg-primary-600 text-white font-medium' : 'text-slate-600 hover:bg-slate-50'}`}
            >{p.label}</button>
          ))}
        </div>
      </div>

      {points.length ? (
        <>
          <PriceChart points={points} visible={active.visible} />
          <div className="overflow-x-auto mt-4">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className={`${th} !text-left`}>日期</th>
                  {['開盤', '最高', '最低', '收盤', '漲跌', '漲跌幅', '成交量（張）', 'K', 'D', 'DIF', 'MACD', '柱狀圖'].map(h => <th key={h} className={th}>{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map(p => (
                  <tr key={p.date} className="hover:bg-slate-50">
                    <td className={`${td} !text-left font-medium`}>{slashDate(p.date)}</td>
                    <td className={td}>{p.open.toFixed(2)}</td>
                    <td className={td}>{p.high.toFixed(2)}</td>
                    <td className={td}>{p.low.toFixed(2)}</td>
                    <td className={`${td} font-bold`}>{p.close.toFixed(2)}</td>
                    <td className={`px-2 py-2 text-right ${tone(p.change)}`}>{signed(p.change)}</td>
                    <td className={`px-2 py-2 text-right ${tone(p.changePct)}`}>{signed(p.changePct, '%')}</td>
                    <td className={td}>{formatLots(p.volume)}</td>
                    <td className={td}>{p.k.toFixed(1)}</td>
                    <td className={td}>{p.d.toFixed(1)}</td>
                    <td className={td}>{p.dif.toFixed(2)}</td>
                    <td className={td}>{p.macd.toFixed(2)}</td>
                    <td className={`px-2 py-2 text-right ${tone(p.hist)}`}>{signed(p.hist)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown < points.length && (
            <button type="button" onClick={() => setShown(n => n + PAGE * 3)} className="mt-3 w-full py-2 text-sm text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50">
              顯示更多
            </button>
          )}
          <p className="text-xs text-slate-500 mt-3">
            {data?.stale && <span className="font-medium text-alert">股價來源暫時無法更新，以下為 {slashDate(daily[daily.length - 1].date)} 前的資料。</span>}
            {!!data?.splits?.length && (
              <span>
                {data.splits.map(s => slashDate(s.date)).join('、')} 有分割、面額變更或減資，之前的股價與成交量已依恢復買賣參考價調整，與當時成交價不同。
              </span>
            )}
            除權息未還原，當天的跳空會影響均線、KD 與 MACD。週、月最後一根為進行中的週期。
            {data?.official_from
              ? `資料來源：臺灣證券交易所、櫃買中心開放資料（${slashDate(data.official_from)} 起）${daily[0].date < data.official_from ? '，之前的歷史經 FinMind 取得' : ''}。`
              : '資料來源：臺灣證券交易所、櫃買中心（經 FinMind）。'}
            僅供參考，不構成投資建議。
          </p>
        </>
      ) : (
        <p className="text-sm text-slate-500 py-16 text-center">
          {isLoading ? '股價載入中...' : error && /404/.test(String(error)) ? '查無這檔股票的股價資料' : '股價資料暫時無法取得，請稍後再試'}
        </p>
      )}
    </div>
  )
}
