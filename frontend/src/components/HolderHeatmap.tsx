'use client'
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  LineChart,
  Line,
} from 'recharts'
import { shortDate } from '@/lib/price'
import { useChartColors } from '@/lib/theme'
import { summarizeWeek, TOTAL_BRACKET } from '@holder-groups'

interface BracketRow {
  date: string
  bracket: string
  ratio: number
  holders: number
  shares: number
}

interface WeekData {
  date: string
  brackets: BracketRow[]
}

interface Props {
  data: WeekData[]
  stockCode: string
  stockName?: string
}

// The "17" bracket row from the source data IS the 合計 (total) row, so use it
// directly instead of summing all brackets (which would double-count holders).
// Some historical weeks only have partial bracket data (backend still backfilling),
// leaving this row's holders at 0. Treat that as "no data" (null) rather than a real
// 0 so charts show a gap instead of forcing the Y-axis back down to 0.
function totalHolders(brackets: BracketRow[]): number | null {
  const totalRow = brackets.find(b => Number(b.bracket) === TOTAL_BRACKET)
  return totalRow && totalRow.holders > 0 ? totalRow.holders : null
}

// Zoom a Y-axis into the actual data range instead of forcing it to start at 0,
// so week-over-week fluctuations are clearly visible instead of looking flat.
function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function computeZoomDomain(values: (number | null)[], paddingRatio = 0.2, minFloor = 0): [number, number] {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (finite.length === 0) return [0, 1]
  const min = Math.min(...finite)
  const max = Math.max(...finite)
  if (min === max) {
    const pad = Math.max(Math.abs(min) * 0.1, 1)
    return [round2(Math.max(minFloor, min - pad)), round2(max + pad)]
  }
  const pad = (max - min) * paddingRatio
  return [round2(Math.max(minFloor, min - pad)), round2(max + pad)]
}

export function HolderHeatmap({ data, stockCode, stockName }: Props) {
  const cc = useChartColors()
  const tip = { contentStyle: { background: cc.tooltipBg, borderColor: cc.tooltipBorder, color: cc.tooltipText, borderRadius: 6 }, labelStyle: { color: cc.tooltipText } }
  if (!data || data.length === 0) {
    return (
      <div className="flex items-center justify-center h-48 text-slate-400 text-sm">
        暫無持股分布數據
      </div>
    )
  }

  const chartData = [...data]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(week => {
      const g = summarizeWeek(week.brackets)
      return {
        date: shortDate(week.date),
        fullDate: week.date,
        大股東: g.big,
        中實戶: g.upper,
        中股東: g.mid,
        小股東: g.small,
        差異調整: g.adjustment,
        總股東人數: totalHolders(week.brackets),
      }
    })

  const bigRatioDomain = computeZoomDomain(chartData.map(d => d.大股東), 0.25, 0)
  const holderCountDomain = computeZoomDomain(chartData.map(d => d.總股東人數), 0.15, 0)
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-medium text-slate-600 mb-1">持股比例分布趨勢</h3>
        <p className="text-xs text-slate-500 mb-2">大股東＝超過 400 張；中實戶＝超過 100～400 張；中股東＝超過 10～100 張；小股東＝10 張以下</p>
        <ResponsiveContainer width="100%" height={240}>
          <AreaChart data={chartData} margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={cc.grid} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: cc.axis }} stroke={cc.grid} />
            <YAxis tick={{ fontSize: 11, fill: cc.axis }} stroke={cc.grid} unit="%" domain={[0, 100]} allowDataOverflow={true} />
            <Tooltip {...tip} formatter={(v: number) => v.toFixed(2) + '%'} />
            <Legend />
            <Area type="monotone" dataKey="大股東" stackId="1" stroke={cc.up} fill={cc.upFill} />
            <Area type="monotone" dataKey="中實戶" stackId="1" stroke={cc.violet} fill={cc.violetFill} />
            <Area type="monotone" dataKey="中股東" stackId="1" stroke={cc.amber} fill={cc.amberFill} />
            <Area type="monotone" dataKey="小股東" stackId="1" stroke={cc.down} fill={cc.downFill} />
            <Area type="monotone" dataKey="差異調整" stackId="1" stroke={cc.axis} fill={cc.grid} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div>
        <h3 className="text-sm font-medium text-slate-600 mb-2">大股東持有比率趨勢（局部放大）</h3>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={chartData} margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={cc.grid} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: cc.axis }} stroke={cc.grid} />
            <YAxis tick={{ fontSize: 11, fill: cc.axis }} stroke={cc.grid} unit="%" domain={bigRatioDomain} allowDecimals={true} />
            <Tooltip {...tip} formatter={(v: number) => v.toFixed(2) + '%'} />
            <Line type="monotone" dataKey="大股東" name="大股東%" stroke={cc.up} strokeWidth={2} dot={{ r: 3, fill: cc.up }} activeDot={{ r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div>
        <h3 className="text-sm font-medium text-slate-600 mb-2">股東人數趨勢（局部放大）</h3>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={chartData} margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={cc.grid} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: cc.axis }} stroke={cc.grid} />
            <YAxis tick={{ fontSize: 11, fill: cc.axis }} stroke={cc.grid} domain={holderCountDomain} allowDecimals={false} />
            <Tooltip {...tip} />
            <Line type="monotone" dataKey="總股東人數" stroke={cc.blue} strokeWidth={2} dot={{ r: 3, fill: cc.blue }} activeDot={{ r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
