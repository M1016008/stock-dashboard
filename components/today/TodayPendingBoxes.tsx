// components/today/TodayPendingBoxes.tsx
// 「今日」② 条件と ③ ML の箱と、日経平均の内訳の 1 行。まだ読む口が無いので「— 理由」だけ（③ 計画 8 章の字）。
// 予測の当たりを測った数の欄は作らない（オーナー 12/30。別の期間で測り直してから出す）。

import { TodayBoxHead } from '@/components/today/TodayStageBox'
import type { TodayStatusItem, TodayStatusMarket } from '@/lib/today-status'
import { cn } from '@/lib/util/cn'

export const TODAY_PENDING_TEXT = {
  JP: {
    conditions: '準備中。保存した条件と条件トリガーの当てはめのまとめは次の PR で出す',
    ml: '全銘柄の確率を保存する表がまだ無い。今ある上位 80 の点数は確率ではないので出さない',
  },
  US: {
    conditions: '米国株の条件トリガーは毎日の当てはめが無い。保存した条件は日本株だけ',
    ml: '米国株は、全銘柄の確率を保存する計画が無い',
  },
} as const
export const TODAY_NIKKEI_TEXT = '準備中（日経平均の内訳の表がまだ無い）'

const BOX = 'card flex min-w-0 flex-col gap-1.5 px-3.5 py-3'

function MlSide({ up }: { up: boolean }) {
  return (
    <div>
      <div className={cn('pt-1 text-xs font-bold', up ? 'text-[var(--color-price-up-mid)]' : 'text-[var(--color-price-down-mid)]')}>
        {up ? '上昇の確率が高い順' : '下落の確率が高い順'}
      </div>
      <div className="flex justify-between py-1 text-[12.5px] text-[var(--color-text-tertiary)]"><span>—</span><span>—</span></div>
    </div>
  )
}

/** ② と ③。米国株の分かれ道はここ 1 か所（⑤ の U-T1 が、たたんだ 1 行に差し替える） */
export function TodayPendingBoxes({ market, conditions, ml }: { market: TodayStatusMarket; conditions: TodayStatusItem; ml: TodayStatusItem }) {
  const text = TODAY_PENDING_TEXT[market]
  return (
    <>
      <section id="today-conditions" aria-label="条件に当てはまった銘柄" className={BOX}>
        <TodayBoxHead n={2} title="条件に当てはまった銘柄" item={conditions} />
        <div className="rounded-[6px] border border-dashed border-[var(--color-border-default)] px-2.5 py-3.5 text-center text-[12.5px] text-[var(--color-text-secondary)]">
          <b className="text-[15px] text-[var(--color-text-primary)]">—</b>
          <br />
          {text.conditions}
        </div>
      </section>
      <section id="today-ml" aria-label="ML の確率" className={BOX}>
        <TodayBoxHead n={3} title="ML の確率" note="参考・精度検証中" item={ml} />
        <MlSide up />
        <MlSide up={false} />
        <div className="rounded-[5px] bg-amber-100 px-2.5 py-[5px] text-xs text-amber-800">— {text.ml}</div>
      </section>
    </>
  )
}

/** 日経平均の内訳（日本株だけ）。② の表ができるまで 1 行（⑤-12） */
export function TodayNikkeiLine() {
  return (
    <section aria-label="日経平均の内訳" className="card flex flex-wrap items-baseline gap-x-2 px-3.5 py-3">
      <h2 className="m-0 text-sm font-bold text-[var(--color-text-primary)]">前の日の日経平均の内訳</h2>
      <span className="text-[11px] text-[var(--color-text-tertiary)]">— {TODAY_NIKKEI_TEXT}</span>
    </section>
  )
}
