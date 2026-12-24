/**
 * 寫入 API 的驗證。index.ts 的路由對所有非 GET 請求統一檢查，新增寫入 API 時不需另外處理。
 *
 * - 自動化工作（GitHub Actions）：X-Relay-Key，由共用的 FINMIND_TOKEN 衍生，不傳送密鑰本身。
 * - 網頁上的人工操作（儲存選股、上傳 CSV）：X-Admin-Key，值為 Worker secret ADMIN_KEY。
 */
import { relayKey } from "./prices";

export const MIN_ADMIN_KEY_LENGTH = 16;

export interface AuthSecrets { FINMIND_TOKEN?: string; ADMIN_KEY?: string }

/** 比對雜湊值，讓所需時間與內容無關。 */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** 通過時回傳 null，否則回傳狀態碼與訊息。 */
export async function checkWriteAccess(headers: Headers, env: AuthSecrets): Promise<{ status: number; message: string } | null> {
  const relay = headers.get("X-Relay-Key");
  if (relay && env.FINMIND_TOKEN && await sameSecret(relay, await relayKey(env.FINMIND_TOKEN))) return null;
  const admin = headers.get("X-Admin-Key");
  if (admin) {
    const expected = env.ADMIN_KEY?.trim() || "";
    if (expected.length < MIN_ADMIN_KEY_LENGTH) return { status: 503, message: "伺服器尚未設定管理金鑰（ADMIN_KEY）" };
    if (await sameSecret(admin, expected)) return null;
  }
  return { status: 401, message: relay || admin ? "金鑰不正確" : "需要管理金鑰才能寫入" };
}
