/** SWR 用。HTTP 錯誤要拋出，否則錯誤內容會被當成空清單，畫面誤顯示「0 檔」；拋出後 SWR 會自動重試。 */
export async function fetcher<T = any>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}
