/**
 * 每週資料更新後，以網頁的預設篩選儲存上市、上櫃「起漲潛力」前 20 檔（.github/workflows/main.yml）。
 * 已有同週、同市場、同計分版本的快照時略過，不覆蓋手動儲存的名單。
 *
 * 用法：FINMIND_TOKEN=... npx tsx scripts/save-screener.ts YYYYMMDD
 */
import { createHash } from 'node:crypto'
import { buildSnapshot, filterPool, scorePool, topRows } from '../src/lib/screener'
import type { ScreenerRow } from '../src/lib/screener'
import { SCORE_VERSION } from '../src/lib/scoring'

const API = process.env.MSH_API || 'https://msh-api.tw-mywu.workers.dev'
const RETRY_MS = Number(process.env.RETRY_MS || 30_000)
const ATTEMPTS = 10
/** 正常每個市場約 800～1,100 檔；遠低於此表示資料不完整 */
const MIN_ROWS = 300

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, init)
  const text = await res.text()
  if (!res.ok) throw new Error(`${path.split('?')[0]} HTTP ${res.status}：${text.slice(0, 200)}`)
  return JSON.parse(text) as T
}

/** 暫時性錯誤或排行快取尚未更新到這一週時重試 */
async function retry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn() } catch (e) {
      if (i >= ATTEMPTS) throw e
      console.log(`${label} 第 ${i} 次：${(e as Error).message}，稍後重試`)
      await sleep(RETRY_MS)
    }
  }
}

interface Changes { meta: { week_dates: string[] }; data: ScreenerRow[] }
interface History { dates: { snapshot_date: string; market: string; score_version: number }[] }

async function saveMarket(market: string, label: string, date: string, key: string) {
  const history = await retry(label, () => api<History>('/api/screener-history?limit=1'))
  if (history.dates.some(d => d.snapshot_date === date && d.market === market && d.score_version === SCORE_VERSION)) {
    console.log(`${label} ${date} 已有快照，略過`)
    return
  }
  const changes = await retry(label, async () => {
    const res = await api<Changes>(`/api/big-holder-changes?market=${market}&limit=5000&sort=total_change&weeks=12&include_price=1`)
    const latest = res.meta.week_dates.at(-1)
    if (latest !== date) throw new Error(`排行最新週為 ${latest}，等待 ${date}`)
    if (res.data.length < MIN_ROWS) throw new Error(`排行只有 ${res.data.length} 檔`)
    return res
  })
  const prices = await retry(label, () => api<{ data: Record<string, { close: number; change_pct: number }> }>('/api/prices'))
  const pool = filterPool(changes.data, { industry: '', minRatio: 0, maxRatio: 100 })
  const top = topRows(scorePool(pool, changes.meta.week_dates), () => ({ bonus: 0, extra: {} }))
  if (!top.length) throw new Error('沒有入選標的')
  const result = await retry(label, () => api<{ message: string }>('/api/screener-snapshot', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay-Key': key },
    body: JSON.stringify(buildSnapshot(top, date, market, prices.data || {})),
  }))
  console.log(`${label} ${date}：${result.message}（${top.slice(0, 5).map(r => `${r.stock_code} ${r.stock_name} ${r.score}`).join('、')}…）`)
}

async function main() {
  const date = process.argv[2] || ''
  if (!/^\d{8}$/.test(date)) throw new Error('請指定資料日期 YYYYMMDD')
  if (!process.env.FINMIND_TOKEN) throw new Error('未設定 FINMIND_TOKEN')
  const key = createHash('sha256').update(`msh-price-relay:${process.env.FINMIND_TOKEN}`).digest('hex')
  for (const [market, label] of [['twse', '上市'], ['tpex', '上櫃']]) {
    try { await saveMarket(market, label, date, key) } catch (e) {
      // 一個市場失敗時仍儲存另一個
      console.log(`::error::${label} 選股快照未儲存：${(e as Error).message}`)
      process.exitCode = 1
    }
  }
}

main().catch(e => { console.log(`::error::${(e as Error).message}`); process.exitCode = 1 })
