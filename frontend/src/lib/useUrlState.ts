'use client'

import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * 與網址參數同步的狀態：從個股頁返回、重新整理或分享連結時，能還原原本的畫面。
 * 使用 replaceState，切換選項不會增加瀏覽記錄，「返回」一次就回到前一頁。
 * 等於預設值時不寫入網址；allowed 以外的值會忽略。
 */
export function useUrlState<T extends string>(key: string, initial: T, allowed?: readonly T[]): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial)

  // 靜態匯出的 HTML 是預設值，掛載後才能讀網址；用 layout effect 避免閃一下預設畫面
  useIsoLayoutEffect(() => {
    const v = new URLSearchParams(window.location.search).get(key) as T | null
    if (v !== null && v !== initial && (!allowed || allowed.includes(v))) setValue(v)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const update = useCallback((v: T) => {
    setValue(v)
    const url = new URL(window.location.href)
    if (v === initial) url.searchParams.delete(key)
    else url.searchParams.set(key, v)
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  }, [key, initial])

  return [value, update]
}
