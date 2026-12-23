'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { SkillDashboard } from '@/components/SkillDashboard'
import { SearchBar } from '@/components/SearchBar'
import { HolderNote } from '@/components/HolderNote'
import { useUrlState } from '@/lib/useUrlState'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'https://msh-api.tw-mywu.workers.dev'
const fetcher = (url: string) => fetch(url).then(r => r.json())

interface IndustriesResp { industries: string[] }

function IndustrySelect({ market, value, onChange }: {
  market: 'twse' | 'tpex'
  value: string
  onChange: (v: string) => void
}) {
  const { data } = useSWR<IndustriesResp>(
    `${API_BASE}/api/industries?market=${market}`,
    fetcher,
    { revalidateOnFocus: false }
  )
  const industries: string[] = data?.industries || []
  if (industries.length === 0) return null
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="flex-1 min-w-0 sm:flex-none max-w-full text-sm border border-slate-200 rounded px-2 py-1.5 text-slate-600 bg-white hover:border-slate-300 focus:outline-none focus:border-primary-400"
    >
      <option value="">{market === 'twse' ? '全部上市產業' : '全部上櫃產業'}</option>
      {industries.map(ind => <option key={ind} value={ind}>{ind}</option>)}
    </select>
  )
}

interface ConceptsResp { concepts: string[]; map: Record<string, string[]> }

function ConceptSelect({ market, value, onChange }: {
  market: 'twse' | 'tpex'
  value: string
  onChange: (v: string) => void
}) {
  const { data } = useSWR<ConceptsResp>(
    `${API_BASE}/api/concepts?market=${market}`,
    fetcher,
    { revalidateOnFocus: false }
  )
  const concepts: string[] = data?.concepts || []
  if (concepts.length === 0) return null
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="flex-1 min-w-0 sm:flex-none max-w-full text-sm border border-slate-200 rounded px-2 py-1.5 text-slate-600 bg-white hover:border-slate-300 focus:outline-none focus:border-primary-400"
    >
      <option value="">全部概念股</option>
      {concepts.map(c => <option key={c} value={c}>{c}</option>)}
    </select>
  )
}

type TabId = 'twse' | 'tpex'

const TABS: { id: TabId; label: string; sub: string }[] = [
  { id: 'twse', label: '上市', sub: '台灣證交所' },
  { id: 'tpex', label: '上櫃', sub: '台灣櫃買中心' },
]

export default function HomePage() {
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useUrlState<TabId>('market', 'twse', ['twse', 'tpex'])
  const [twseIndustry, setTwseIndustry] = useUrlState<string>('twse_industry', '')
  const [tpexIndustry, setTpexIndustry] = useUrlState<string>('tpex_industry', '')
  const [twseConcept, setTwseConcept] = useState('')
  const [tpexConcept, setTpexConcept] = useState('')

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 md:gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900">大股東持有比率週增減排行</h1>
          <p className="text-sm text-slate-600 mt-1">大股東持有比率週增減排行，按累計增幅由高至低排序</p>
        </div>
        <SearchBar value={searchQuery} onChange={setSearchQuery} placeholder="搜尋股票代號或名稱..." />
      </div>

      <HolderNote />

      <div className="card p-0">
        <div className="flex flex-wrap items-stretch border-b border-surface-border">
          {TABS.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={[
                'flex flex-1 sm:flex-none justify-center sm:justify-start items-center gap-1.5 px-4 sm:px-5 py-3 text-sm font-medium whitespace-nowrap transition-colors border-b-2 -mb-px',
                activeTab === tab.id
                  ? 'border-primary-500 text-primary-700 bg-primary-50'
                  : 'border-transparent text-slate-600 hover:text-slate-800 hover:bg-slate-50',
              ].join(' ')}
            >
              <span className="font-semibold">{tab.label}</span>
              <span className={['text-xs hidden sm:inline', activeTab === tab.id ? 'text-primary-500' : 'text-slate-500'].join(' ')}>{tab.sub}</span>
            </button>
          ))}
          <div className="w-full lg:w-auto lg:ml-auto flex flex-wrap items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 lg:py-0 border-t lg:border-t-0 border-surface-border">
            {activeTab === 'twse' && (
              <IndustrySelect market="twse" value={twseIndustry} onChange={setTwseIndustry} />
            )}
            {activeTab === 'tpex' && (
              <IndustrySelect market="tpex" value={tpexIndustry} onChange={setTpexIndustry} />
            )}
            {activeTab === 'twse' && (
              <ConceptSelect market="twse" value={twseConcept} onChange={setTwseConcept} />
            )}
            {activeTab === 'tpex' && (
              <ConceptSelect market="tpex" value={tpexConcept} onChange={setTpexConcept} />
            )}
            <span className="hidden sm:inline text-sm text-slate-500 whitespace-nowrap">集保所 TDCC</span>
          </div>
        </div>

        {activeTab === 'twse' && (
          <SkillDashboard market="twse" searchQuery={searchQuery} industry={twseIndustry} showEtf={false} etfOnly={false} concept={twseConcept} />
        )}
        {activeTab === 'tpex' && (
          <SkillDashboard market="tpex" searchQuery={searchQuery} industry={tpexIndustry} showEtf={false} etfOnly={false} concept={tpexConcept} />
        )}
      </div>
    </div>
  )
}
