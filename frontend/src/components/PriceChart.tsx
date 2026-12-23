'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries, LineSeries, LineStyle,
} from 'lightweight-charts'
import type { IChartApi, MouseEventParams, Time } from 'lightweight-charts'
import { useChartColors } from '@/lib/theme'
import { formatLots, isoDate, MA_PERIODS, slashDate } from '@/lib/kline'
import type { Point } from '@/lib/kline'

/** 四個窗格的高度比例：K 線、成交量、KD、MACD */
const STRETCH = [5, 1.6, 2, 2]
const HEIGHT = 640

const signed = (v: number) => (v > 0 ? '+' : '') + v.toFixed(2)

interface Props {
  points: Point[]
  /** 預設顯示的 K 棒數 */
  visible: number
}

export function PriceChart({ points, visible }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const cc = useChartColors()
  const maColors = useMemo(() => [cc.amber, cc.violet, cc.blue], [cc.amber, cc.violet, cc.blue])
  const [hover, setHover] = useState<number | null>(null)
  const [tops, setTops] = useState<number[]>([])
  const colorKey = JSON.stringify(cc)

  useEffect(() => {
    const el = box.current
    if (!el || !points.length) return
    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' }, textColor: cc.axis, fontSize: 12,
        panes: { enableResize: false, separatorColor: cc.grid },
      },
      grid: { vertLines: { color: cc.grid, style: LineStyle.Dotted }, horzLines: { color: cc.grid, style: LineStyle.Dotted } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: cc.grid, minimumWidth: 64 },
      timeScale: { borderColor: cc.grid, rightOffset: 2 },
      localization: { locale: 'zh-TW', dateFormat: 'yyyy/MM/dd' },
      // 讓手機可以直接上下捲動頁面
      handleScroll: { vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: { price: false, time: true } },
    })
    const time = (p: Point) => isoDate(p.date) as Time
    const quiet = { priceLineVisible: false, lastValueVisible: false }
    const line = (color: string, pane: number, value: (p: Point) => number | null) =>
      chart.addSeries(LineSeries, { color, lineWidth: 2, crosshairMarkerVisible: false, ...quiet }, pane)
        .setData(points.map(p => { const v = value(p); return v == null ? { time: time(p) } : { time: time(p), value: v } }))

    chart.addSeries(CandlestickSeries, {
      upColor: cc.up, borderUpColor: cc.up, wickUpColor: cc.up,
      downColor: cc.down, borderDownColor: cc.down, wickDownColor: cc.down,
    }, 0).setData(points.map(p => ({ time: time(p), open: p.open, high: p.high, low: p.low, close: p.close })))
    MA_PERIODS.forEach((_, i) => line(maColors[i], 0, p => p.ma[i]))

    chart.addSeries(HistogramSeries, { priceFormat: { type: 'custom', minMove: 1, formatter: (v: number) => formatLots(v * 1000) }, ...quiet }, 1)
      .setData(points.map(p => ({ time: time(p), value: p.volume / 1000, color: p.close >= p.open ? cc.up : cc.down })))

    line(cc.blue, 2, p => p.k)
    line(cc.amber, 2, p => p.d)

    chart.addSeries(HistogramSeries, quiet, 3)
      .setData(points.map(p => ({ time: time(p), value: p.hist, color: p.hist >= 0 ? cc.up : cc.down })))
    line(cc.blue, 3, p => p.dif)
    line(cc.amber, 3, p => p.macd)

    // 上方留白給圖例；手機圖例會折成三行，K 棒也顯示少一點
    const narrow = el.clientWidth < 560
    chart.panes().forEach((p, i) => {
      p.setStretchFactor(STRETCH[i])
      p.priceScale('right').applyOptions({ scaleMargins: { top: i ? 0.24 : narrow ? 0.24 : 0.16, bottom: i === 1 ? 0 : 0.06 } })
    })
    chart.timeScale().setVisibleLogicalRange({ from: points.length - (narrow ? Math.round(visible / 2) : visible), to: points.length + 1 })

    const place = () => {
      let y = 0
      setTops(chart.panes().map(p => { const t = y; y += p.getHeight() + 1; return t }))
    }
    // 窗格高度要等圖表排版後才讀得到
    const raf = requestAnimationFrame(() => requestAnimationFrame(place))
    const onMove = (e: MouseEventParams) => {
      const i = e.logical
      setHover(e.point && i != null && i >= 0 && i < points.length ? i : null)
    }
    chart.subscribeCrosshairMove(onMove)
    return () => { cancelAnimationFrame(raf); chart.remove(); setHover(null) }
    // colorKey 代表整組配色
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, visible, colorKey])

  const p = points[hover ?? points.length - 1] ?? points[points.length - 1]
  if (!p) return null
  const tone = (v: number | null) => ({ color: !v ? cc.axis : v > 0 ? cc.up : cc.down })
  const label = 'absolute left-1 right-[68px] z-10 pointer-events-none flex flex-wrap gap-x-3 text-xs tabular-nums text-slate-600'

  return (
    <div className="relative" style={{ height: HEIGHT }}>
      <div ref={box} className="absolute inset-0" role="img" aria-label="K 線、成交量、KD 與 MACD 圖" />
      {tops.length === 4 && (
        <>
          <div className={label} style={{ top: tops[0] + 2 }}>
            <span className="font-medium text-slate-800">{slashDate(p.date)}</span>
            <span>開 {p.open.toFixed(2)}</span><span>高 {p.high.toFixed(2)}</span><span>低 {p.low.toFixed(2)}</span>
            <span style={tone(p.change)}>
              收 {p.close.toFixed(2)}{p.change != null && p.changePct != null && `（${signed(p.change)}，${signed(p.changePct)}%）`}
            </span>
            {MA_PERIODS.map((n, i) => <span key={n} style={{ color: maColors[i] }}>MA{n} {p.ma[i]?.toFixed(2) ?? '—'}</span>)}
          </div>
          <div className={label} style={{ top: tops[1] + 2 }}><span>成交量 {formatLots(p.volume)} 張</span></div>
          <div className={label} style={{ top: tops[2] + 2 }}>
            <span>KD<span className="hidden sm:inline">(9,3,3)</span></span>
            <span style={{ color: cc.blue }}>K {p.k.toFixed(1)}</span><span style={{ color: cc.amber }}>D {p.d.toFixed(1)}</span>
          </div>
          <div className={label} style={{ top: tops[3] + 2 }}>
            <span className="hidden sm:inline">MACD(12,26,9)</span>
            <span style={{ color: cc.blue }}>DIF {p.dif.toFixed(2)}</span><span style={{ color: cc.amber }}>MACD {p.macd.toFixed(2)}</span>
            <span style={tone(p.hist)}>柱 {signed(p.hist)}</span>
          </div>
        </>
      )}
    </div>
  )
}
