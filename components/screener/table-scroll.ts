// components/screener/table-scroll.ts
//
// 統合スクリーナーの表の箱の中の位置（③ T3a）。見出しが止まる箱なので、検索が変わったら上位の行から見せる。
// 詳細から戻った時は、同じ検索の結果にだけ前の位置を戻す。表示列だけを変えた時（同じ検索）は動かさない（Codex 12/30）。

export type PendingTableScroll = { key: string; top: number }

// 検索の中身（API に送る物）。表示列は入れない
export function tableSearchKey(state: { asOf: string; conditions: unknown; sort: string; direction: string; page: number }): string {
  return JSON.stringify({ asOf: state.asOf || null, conditions: state.conditions, sort: state.sort, direction: state.direction, page: state.page })
}

// sessionStorage に残した位置。読めない形・前の形（数だけ）は無かったことにする
export function parsePendingTableScroll(raw: string | null): PendingTableScroll | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<PendingTableScroll> | null
    if (!value || typeof value.key !== 'string' || typeof value.top !== 'number' || !Number.isFinite(value.top) || value.top <= 0) return null
    return { key: value.key, top: value.top }
  } catch {
    return null
  }
}

// 新しい結果を描いた時の箱の位置。null は動かさない
export function tableScrollAfterResponse(pending: PendingTableScroll | null, responseKey: string, shownKey: string | null): number | null {
  if (pending && pending.key === responseKey) return pending.top
  return responseKey === shownKey ? null : 0
}
