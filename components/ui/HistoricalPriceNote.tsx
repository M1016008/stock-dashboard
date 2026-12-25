// components/ui/HistoricalPriceNote.tsx
//
// 実株価の過去の結果を出す画面に置く注意書き。
// AGENTS.md「実株価の過去の結果を使う研究・表示」の 3 で、画面に必ず書くと決めている 2 つの文。
// 米国株は Tiingo の調整済みの値を使う。Tiingo の公式の文書（https://www.tiingo.com/documentation/end-of-day）では、
// 調整は分割と配当の両方を含むので、米国株は「配当を含まない」でなく「分割と配当で調整した値」と書く（12/21 オーナー指示）。
// 研究 Store（E039/E043）は日本株・米国株とも分割だけの調整で配当を含まないので、既定の文のままにする。

import { Notice } from '@/components/ui/EmptyState'
import type { MarketCode } from '@/lib/markets'

export const HISTORICAL_PRICE_NOTE = '配当を含まない株価の値動きです。過去の参考値であり予測ではない点にご注意ください。'
export const US_HISTORICAL_PRICE_NOTE = '分割と配当で調整した株価の値動きです。過去の参考値であり予測ではない点にご注意ください。'

export function HistoricalPriceNote({ market = 'JP' }: { market?: MarketCode }) {
  return <Notice tone="neutral">{market === 'US' ? US_HISTORICAL_PRICE_NOTE : HISTORICAL_PRICE_NOTE}</Notice>
}
