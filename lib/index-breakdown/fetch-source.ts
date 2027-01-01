// 日経のファイルを取る部分（設計書 3-5）。DB は開かない（1 日 1 回の決まりは、呼ぶ側が記録の表で見る）。
// - 相手は indexes.nikkei.co.jp だけ（URL はコードに固定）。ホスト名が違えば取りに行かない。
// - 転送（3xx）は追わない。304 は unchanged。If-Modified-Since を付ける。
// - 403 と cf-mitigated: challenge と HTML の Content-Type は blocked。確かめ画面は通り抜けない（ブラウザのふり・クッキーなし）。
// - User-Agent は一般的な名前だけ。大きさに上限（1 MB）。
import { createHash } from 'node:crypto'

export const NIKKEI_HOST = 'indexes.nikkei.co.jp'
export const NIKKEI_SOURCES = {
  daily_close_csv: `https://${NIKKEI_HOST}/nkave/historical/nikkei_stock_average_daily_jp.csv`,
  factor_csv: `https://${NIKKEI_HOST}/nkave/archives/file/nikkei_225_price_adjustment_factor_jp.csv`,
} as const
export type NikkeiSourceKind = keyof typeof NIKKEI_SOURCES
export const SOURCE_FETCH_USER_AGENT = 'index-file-fetch/1.0'
export const SOURCE_FETCH_MAX_BYTES = 1_000_000

export type FetchOutcome =
  | { status: 'success'; httpStatus: number; contentType: string | null; lastModified: string | null; bytes: Uint8Array; sha256: string }
  | { status: 'unchanged' | 'failed' | 'blocked'; httpStatus: number | null; contentType: string | null; lastModified: string | null; error: string | null }

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export async function fetchSourceFile(
  url: string,
  lastModified: string | null,
  fetchImpl: FetchLike = fetch,
  maxBytes = SOURCE_FETCH_MAX_BYTES,
): Promise<FetchOutcome> {
  const failed = (status: 'failed' | 'blocked', error: string, response?: Response): FetchOutcome => ({
    status, error, httpStatus: response?.status ?? null,
    contentType: response?.headers.get('content-type') ?? null, lastModified: response?.headers.get('last-modified') ?? null,
  })
  let parsed: URL
  try { parsed = new URL(url) } catch { return failed('failed', 'URL が読めません') }
  if (parsed.protocol !== 'https:' || parsed.hostname !== NIKKEI_HOST || parsed.port !== '') {
    return failed('failed', `取りに行く相手は ${NIKKEI_HOST} だけです`)
  }
  const headers: Record<string, string> = { 'User-Agent': SOURCE_FETCH_USER_AGENT, Accept: 'text/csv' }
  if (lastModified) headers['If-Modified-Since'] = lastModified
  let response: Response
  try {
    response = await fetchImpl(parsed.toString(), { method: 'GET', redirect: 'manual', headers, credentials: 'omit' })
  } catch (error) {
    return failed('failed', `つながりませんでした: ${error instanceof Error ? error.message : String(error)}`)
  }
  const contentType = response.headers.get('content-type')
  if (response.status === 304) {
    return { status: 'unchanged', httpStatus: 304, contentType, lastModified: response.headers.get('last-modified') ?? lastModified, error: null }
  }
  if (response.status === 403 || response.headers.get('cf-mitigated') === 'challenge') return failed('blocked', '確かめ画面か拒否（通り抜けない）', response)
  if (response.status >= 300 && response.status < 400) return failed('failed', `転送 ${response.status} は追いません`, response)
  if (!response.ok) return failed('failed', `HTTP ${response.status}`, response)
  if (contentType && /html/i.test(contentType)) return failed('blocked', 'HTML が返った（確かめ画面の見込み）', response)
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) return failed('failed', `大きすぎます（${declared} バイト）`, response)
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body?.getReader()
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) { await reader.cancel(); return failed('failed', `大きすぎます（${maxBytes} バイトを超えた）`, response) }
      chunks.push(value)
    }
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  if (/^\s*</.test(new TextDecoder('latin1').decode(bytes.subarray(0, 64)))) return failed('blocked', '中身が HTML に見えます', response)
  return {
    status: 'success', httpStatus: response.status, contentType, lastModified: response.headers.get('last-modified'),
    bytes, sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}
