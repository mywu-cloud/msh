import { Info } from 'lucide-react'

/** 大股東定義與使用警語，所有顯示大股東週增減的頁面共用。 */
export function HolderNote() {
  return (
    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-100 text-xs text-slate-600">
      <Info className="w-4 h-4 mt-0.5 flex-shrink-0 text-amber-600" />
      <p>
        <span className="font-semibold text-slate-700">大股東＝持股超過 400 張。</span>
        大股東週增減與當週股價同步，對下週幾乎沒有預測力。僅供參考，非投資建議。
      </p>
    </div>
  )
}
