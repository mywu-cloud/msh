'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

const KEY = 'msh-visited-path'

/** 放在 layout：記下目前頁面，讓 BackLink 知道是否從站內其他頁面進來。 */
export function PathTracker() {
  const pathname = usePathname()
  useEffect(() => {
    try {
      const [current] = JSON.parse(sessionStorage.getItem(KEY) || '[]') as string[]
      if (pathname && pathname !== current) sessionStorage.setItem(KEY, JSON.stringify([pathname, current].filter(Boolean)))
    } catch { /* 無法使用 sessionStorage 時，返回連結會回到首頁 */ }
  }, [pathname])
  return null
}

function cameFromSite(): boolean {
  try { return (JSON.parse(sessionStorage.getItem(KEY) || '[]') as string[]).length > 1 } catch { return false }
}

/** 回到上一頁；若是直接開啟這個網址（沒有站內上一頁），則回首頁。 */
export function BackLink({ className = '' }: { className?: string }) {
  const router = useRouter()
  return (
    <Link
      href="/"
      onClick={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || !cameFromSite()) return
        e.preventDefault()
        router.back()
      }}
      className={`back-link inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 ${className}`}
    >
      <ArrowLeft className="w-4 h-4" /> 返回
    </Link>
  )
}
