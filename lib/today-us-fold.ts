// 「今日」の米国株（U-T1、案 B）：無い 3 つをたたむ 1 行の文と、① の全幅の行の「変わった桁」の文（DB を読まない）。
// 見本 design-20261230/us-01-today.html の foldedLine（:456-463）と moveText（:285）。オーナー 12/30 ⑤-18：米国株の今日はたたむ。
import { changedStageCodeAxes } from '@/lib/stage-transition-scanner'
import type { TodayStatusItem } from '@/lib/today-status'

/** 「日A 2→1・週B 3→1」。どちらかが 6 桁でない・変わっていない時は空。 */
export function stageMoveText(fromCode: string, toCode: string): string {
  return changedStageCodeAxes(fromCode, toCode).map((axis) => `${axis.label} ${axis.from}→${axis.to}`).join('・')
}

export interface UsTodayFoldedItem {
  label: string
  value: string
  /** 押さえた時に出す理由（title）。 */
  why: string
}

// 字は短い事実だけにする（日付・モデルの名前・画面の名前など開発の記録の言葉は出さない。オーナー 12/30 の P4 の「開発の言葉は出さない」に合わせた ⑤ の判断）
/** たたむ 1 行の 3 つ。savedTriggerCount は保存した米国株の条件トリガーの数（読めなかった時は null で、数を書かない）。 */
export function usTodayFoldedItems(savedTriggerCount: number | null): UsTodayFoldedItem[] {
  const triggers = savedTriggerCount != null && Number.isInteger(savedTriggerCount) && savedTriggerCount >= 0
    ? `保存した条件トリガー ${savedTriggerCount} 個は、押した時だけ当てはめる`
    : '条件トリガーは、押した時だけ当てはめる'
  return [
    {
      label: '② 条件に当てはまった銘柄',
      value: `— 毎日当てはめている条件が無い（${triggers}）`,
      why: '保存した条件と、条件トリガーの毎日の当てはめは、日本株だけ',
    },
    {
      label: '③ ML の確率',
      value: '— 米国株には無い',
      why: 'ML の確率は、日本株だけ出している',
    },
    {
      label: '指数の内訳',
      value: '— 日本株（日経平均）だけ',
      why: 'S&P 500 などの内訳は持っていない',
    },
  ]
}

/** 米国株の更新の帯：「条件の当てはめ」「ML の確率」は外す（たたむ 1 行が理由を出す。見本 us-01-today.html の statusRow）。 */
export function usTodayBandItems(items: readonly TodayStatusItem[]): TodayStatusItem[] {
  return items.filter((item) => item.key !== 'conditions' && item.key !== 'ml')
}
