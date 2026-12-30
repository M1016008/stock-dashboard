// 「今日」の上の帯の「売買代金の下限」。① ステージが変わった銘柄（ML の ③ は後の PR）で、この額より少ない銘柄を除く。
// 段は 2026-12-30 にオーナーが決めた: 日本株 1・5・10・50・100 億円、米国株 $1M〜$100M。初めは一番下の段。
// URL の値は円・ドルの整数（遷移の画面の minAvgTurnover と同じ単位なので、そのまま渡せる）。
// 単位と入力の読みは lib/turnover-bands.ts を読むだけ。あちらの TURNOVER_BANDS は「範囲」なので下限には使わない。

import { customTurnoverIdFromInput, TURNOVER_INPUT_UNIT, type TurnoverMarket } from '@/lib/turnover-bands'

export const TURNOVER_FLOOR_PARAM = { JP: 'jpMinTurnover', US: 'usMinTurnover' } as const satisfies Record<TurnoverMarket, string>

export const TURNOVER_FLOOR_STEPS = {
  JP: [1e8, 5e8, 1e9, 5e9, 1e10],
  US: [1e6, 5e6, 1e7, 5e7, 1e8],
} as const satisfies Record<TurnoverMarket, readonly number[]>

export type TurnoverFloor = {
  market: TurnoverMarket
  /** 下限（円・ドル）。この額ちょうどの銘柄は入る */
  min: number
  /** 段の位置（0 が初めの段）。段に無い額は null */
  step: number | null
  /** 自分で入れた額（段と同じ額は段にする） */
  custom: boolean
  /** 「1億円以上」「$2.5M以上」 */
  label: string
}

/** URL の値は 15 桁までの整数だけ（「1e9」「2.5」「min-max」の形は読まない） */
const FLOOR_PATTERN = /^\d{1,15}$/

/** 段のボタンの字（「5億」「$5M」）。入力の単位（億円・$M）で、端数は丸めずに出す */
export function turnoverFloorStepText(market: TurnoverMarket, min: number): string {
  const amount = (min / TURNOVER_INPUT_UNIT[market].value).toLocaleString('ja-JP', { maximumFractionDigits: 8 })
  return market === 'US' ? `$${amount}M` : `${amount}億`
}

function turnoverFloorOf(market: TurnoverMarket, min: number): TurnoverFloor {
  const index = (TURNOVER_FLOOR_STEPS[market] as readonly number[]).indexOf(min)
  const step = index < 0 ? null : index
  const label = `${turnoverFloorStepText(market, min)}${market === 'US' ? '' : '円'}以上`
  return { market, min, step, custom: step == null, label }
}

/** URL の値を読む。無い・読めない・負・15 桁超・上限つきの値は初めの段にする（黙ってほかの段にはしない） */
export function parseTurnoverFloor(market: TurnoverMarket, raw: string | string[] | null | undefined): TurnoverFloor {
  if (typeof raw !== 'string' || !FLOOR_PATTERN.test(raw)) return turnoverFloorOf(market, TURNOVER_FLOOR_STEPS[market][0])
  return turnoverFloorOf(market, Number(raw))
}

/** 金額の欄の字（億円・$M）を URL の値（円・ドルの整数）にする。空・読めない・負・15 桁超は null */
export function turnoverFloorFromInput(market: TurnoverMarket, text: string): number | null {
  if (text.trim() === '') return null
  // 上限を空にした「min-」の形で検める（単位・丸め・15 桁の線を売買候補の欄とそろえる）
  const id = customTurnoverIdFromInput(market, text, '')
  return id == null ? null : Number(id.slice(0, -1))
}

/** 金額の欄に入れておく字。段が選ばれている（customMin が null）ときは空。自分で入れた額のときは、
 * 覚えた字が同じ額ならその字、違えば URL の額（表示を決めるのは URL だけ） */
export function turnoverFloorInputText(market: TurnoverMarket, customMin: number | null, stored: unknown): string {
  if (customMin == null) return ''
  if (typeof stored === 'string' && turnoverFloorFromInput(market, stored) === customMin) return stored
  return String(customMin / TURNOVER_INPUT_UNIT[market].value)
}
