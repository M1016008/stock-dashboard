// 過去の値動きを読む・集計する・画面に出してよい期間と、除く銘柄（AGENTS.md「実株価の過去の結果を使う研究・表示」）。
// 2023〜2024 は Validation、2025〜 は Holdout で封印されているので、結果の期間の終わりもこの日までにする。
// lib/research/jp-research-refetch.ts の DISCOVERY_END と同じ日（試験で確かめる）。
export const DISCOVERY_END = '2022-12-30'

// 分割の補正漏れが確かめられた 18 銘柄と、原因の分からない段差がある 1773（docs/operations/STATUS.md の
// 「日本株の研究 Store (E039) を使うときの除外」）。事前登録した研究のスクリプト
// （scripts/analyze-six-stage-transitions-prereg.ts の SPLIT_EXCLUDED）は、研究の記録どおり自分の写しを持つ。
export const JP_SPLIT_EXCLUDED_TICKERS = [
  '1663', '1899', '2163', '2303', '2436', '3091', '3176', '3193', '3673', '4099',
  '4452', '4641', '6863', '7425', '7460', '7781', '7846', '8818', '1773',
] as const
