// components/ui/HistoricalPriceNote.tsx
//
// 実株価の過去の結果を出す画面に置く注意書き。
// AGENTS.md「実株価の過去の結果を使う研究・表示」の 3 で、画面に必ず書くと決めている 2 つの文。

import { Notice } from '@/components/ui/EmptyState'

export const HISTORICAL_PRICE_NOTE = '配当を含まない株価の値動きです。過去の参考値であり予測ではない点にご注意ください。'

export function HistoricalPriceNote() {
  return <Notice tone="neutral">{HISTORICAL_PRICE_NOTE}</Notice>
}
