// components/today/TodayPendingBoxes.tsx
// 「今日」② 条件と ③ ML の箱と、日経平均の内訳の 1 行。中身ができるまでは小さな 1 行で「— 準備中」だけ（オーナー 12/30：
// 大きな空白を作らない、開発の言葉は出さない）。予測の当たりを測った数の欄は作らない（オーナー 12/30。別の期間で測り直してから出す）。

import { TodayBoxHead } from '@/components/today/TodayStageBox'
import type { TodayStatusItem, TodayStatusMarket } from '@/lib/today-status'

// 帯と箱の右の字（— の後ろ）。米国株の字は見本 us の字で、乗せると出す（⑤ の U-T1 が米国株をたたんだ 1 行に差し替える）
export const TODAY_PENDING_TEXT = {
  JP: { conditions: '準備中', ml: '準備中' },
  US: {
    conditions: '米国株の条件トリガーは毎日の当てはめが無い。保存した条件は日本株だけ',
    ml: '米国株は、全銘柄の確率を保存する計画が無い',
  },
} as const
export const TODAY_NIKKEI_TEXT = '準備中'

const LINE = 'card flex min-w-0 items-center px-3.5 py-2'

/** ② と ③。米国株の分かれ道はここ 1 か所 */
/** withConditions=false は ② を本物の箱（TodayConditionsBox）で出す日本株の画面。③ だけ 1 行で出す */
export function TodayPendingBoxes({ market, conditions, ml, withConditions = true }: { market: TodayStatusMarket; conditions: TodayStatusItem; ml: TodayStatusItem; withConditions?: boolean }) {
  const text = TODAY_PENDING_TEXT[market]
  const hint = (value: string) => (market === 'US' ? value : undefined)
  return (
    <>
      {withConditions && (
        <section id="today-conditions" aria-label="条件に当てはまった銘柄" className={LINE} title={hint(text.conditions)}>
          <TodayBoxHead n={2} title="条件に当てはまった銘柄" item={conditions} compact />
        </section>
      )}
      <section id="today-ml" aria-label="ML の確率" className={LINE} title={hint(text.ml)}>
        <TodayBoxHead n={3} title="ML の確率" note="参考・精度検証中" item={ml} compact />
      </section>
    </>
  )
}

/** 日経平均の内訳（日本株だけ）。② の表ができるまで 1 行（⑤-12） */
export function TodayNikkeiLine() {
  return (
    <section aria-label="日経平均の内訳" className="card flex min-w-0 flex-wrap items-baseline gap-x-2 px-3.5 py-2">
      <h2 className="m-0 text-sm font-bold text-[var(--color-text-primary)]">前の日の日経平均の内訳</h2>
      <span className="ml-auto text-[11px] text-[var(--color-text-tertiary)]">— {TODAY_NIKKEI_TEXT}</span>
    </section>
  )
}
