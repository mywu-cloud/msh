/** 寫入 API 需要管理金鑰（Worker secret ADMIN_KEY）。輸入一次後存在這個瀏覽器，錯誤時重新詢問。 */
const STORAGE_KEY = 'msh-admin-key'

const read = () => { try { return localStorage.getItem(STORAGE_KEY) || '' } catch { return '' } }
const write = (v: string) => { try { v ? localStorage.setItem(STORAGE_KEY, v) : localStorage.removeItem(STORAGE_KEY) } catch { /* 無法儲存時每次詢問 */ } }

/** 嵌入聊股室時瀏覽器會封鎖 window.prompt，所以自行顯示對話框。取消時回傳空字串。 */
function askKey(message: string): Promise<string> {
  return new Promise(resolve => {
    const d = document.createElement('dialog')
    d.className = 'm-auto w-[min(92vw,24rem)] rounded-xl border border-slate-200 bg-white p-5 text-slate-800'
    d.innerHTML = `<form method="dialog"><h2 class="text-base font-semibold">需要管理金鑰</h2><p class="mt-1 text-sm text-slate-500"></p>
      <input type="password" autocomplete="off" aria-label="管理金鑰" class="mt-3 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
      <div class="mt-4 flex justify-end gap-2"><button value="" formnovalidate class="rounded-lg border border-slate-200 px-4 py-2 text-sm">取消</button>
      <button value="ok" class="rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white">確定</button></div></form>`
    d.querySelector('p')!.textContent = message
    const input = d.querySelector('input')!
    // Enter 送出時視為「確定」，而不是第一個按鈕（取消）
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); d.close('ok') } })
    d.addEventListener('close', () => { d.remove(); resolve(d.returnValue === 'ok' ? input.value.trim() : '') })
    document.body.append(d)
    d.showModal()
    input.focus()
  })
}

/** 帶管理金鑰的 POST；使用者取消輸入時拋出錯誤。 */
export async function adminPost(url: string, init: { body: BodyInit; headers?: Record<string, string> }): Promise<Response> {
  let key = read()
  let message = '這個動作會修改網站資料。金鑰會存在這個瀏覽器，下次不必再輸入。'
  for (;;) {
    if (!key) key = await askKey(message)
    if (!key) throw new Error('已取消')
    const res = await fetch(url, { method: 'POST', body: init.body, headers: { ...init.headers, 'X-Admin-Key': /^[\x21-\x7e]+$/.test(key) ? key : '' } })
    if (res.status !== 401) { write(key); return res }
    write('')
    key = ''
    message = '金鑰不正確，請重新輸入。'
  }
}
