import { AlertTriangle, RefreshCw } from 'lucide-react'

export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-8 text-sm text-slate-500">
      <span className="flex items-center gap-1.5"><AlertTriangle className="w-4 h-4 text-amber-600" />資料暫時載入失敗，稍後會自動重試</span>
      <button onClick={onRetry} className="flex items-center gap-1 px-3 py-1 text-xs rounded border border-slate-200 text-slate-600 hover:text-primary-600 hover:border-primary-300">
        <RefreshCw className="w-3 h-3" />立即重試
      </button>
    </div>
  )
}
