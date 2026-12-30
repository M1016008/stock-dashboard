// 確率 4 列の見せ方（③ T5b で日本株 従来テクニカルの表に作り、T3b で統合スクリーナーの表と同じものを使うためにここへ移した）
import type { ScreenerProbability, ScreenerProbabilityDay } from '@/lib/server/screener/ml-probability'
import type { DataColumn } from '@/components/ui/DataTable'
import { NO_VALUE } from '@/lib/table-format'

export type MlProbabilityDay = ScreenerProbabilityDay
export type ProbKey = keyof ScreenerProbability
// 見出しの下にいつも出す文（12/28 オーナーの指示の文のまま）。条件は ML_PROBABILITY_LABELS.classic（10・20 日とも +10%・−5%）。
// 条件が変わったら scripts/test-screener-ml-probability.ts が止める
export const ML_PROBABILITY_MEANING = '上昇＝+10% に一度でも届く確率、下落＝−5% に一度でも届く確率。条件が違うので、2つの大きさは比べられない'
export const ML_PROBABILITY_GROUP = 'ML予測（参考・精度検証中）'

// 確率の見出しにカーソルを乗せた時: モデルの名前と学習日・結果が出た日の数（学習に使ったデータの正解率は出さない）
function probabilityTitle(probability: MlProbabilityDay | null, horizon: 10 | 20): string {
  const model = probability?.models.find((item) => item.horizonDays === horizon)
  return [
    ML_PROBABILITY_MEANING,
    probability?.status === 'error'
      ? '確率を読めませんでした'
      : model ? `モデル: 上昇 ${model.upModel ?? '—'}・下落 ${model.downModel ?? '—'}（学習日 ${model.trainedAt ?? '不明'}）` : 'この日のモデルの記録はありません',
    `精度検証中（結果が出た日 ${probability?.resolvedDays ?? 0} 日）`,
    '学習に使ったデータの正解率は出しません',
  ].join('\n')
}

export function probabilityColumn<Row extends Partial<ScreenerProbability>>(
  probability: MlProbabilityDay | null, key: ProbKey, label: string, horizon: 10 | 20, color: string, divider = false,
): DataColumn<Row> {
  return {
    key, label: <span title={probabilityTitle(probability, horizon)}>{label}</span>, group: ML_PROBABILITY_GROUP, sortKey: key, width: 'w-[108px]',
    className: divider ? 'border-l border-[#cfd7e2]' : undefined,
    cell: (row) => <ProbabilityCell value={row[key] ?? null} color={color} />,
  }
}

// 確率の欄（見本の案D）: 52px の薄い溝に棒と、整数の %。値が無ければ「—」
// 棒は 0〜100% の目盛り（12/30 オーナー：50% で満ちると 51% と 57% が同じ長さになる）。0 より大きい値は 2px 以上
function probabilityBarWidth(value: number): number {
  if (!(value > 0)) return 0
  return Math.max(2, Math.round(Math.min(100, value) / 100 * 52))
}

function ProbabilityCell({ value, color }: { value: number | null; color: string }) {
  if (value == null || !Number.isFinite(value)) return <span className="block text-right">{NO_VALUE}</span>
  return (
    <span className="flex items-center justify-end gap-[6px]">
      <span className="block h-[6px] w-[52px] overflow-hidden rounded-[3px] bg-[#edf0f4]" aria-hidden="true">
        <span className="block h-[6px] rounded-[3px]" style={{ width: `${probabilityBarWidth(value)}px`, background: color }} />
      </span>
      <span className="inline-block w-[32px] text-right font-mono">{Math.round(value)}%</span>
    </span>
  )
}

// 確率の意味は、カーソルを乗せなくても読めるように表の上にいつも出す（12/28 オーナー）
export function MlProbabilityNote({ probability }: { probability: MlProbabilityDay | null }) {
  return (
    <p className="border-b border-[var(--color-border-subtle)] px-3 py-1.5 text-[11px] leading-[1.6] text-[var(--color-text-secondary)]">
      <span className="font-semibold">{ML_PROBABILITY_GROUP}</span>　{ML_PROBABILITY_MEANING}。
      {probability?.status === 'partial' && <span className="ml-1 text-[var(--color-text-primary)]">この日は一部の銘柄がそろう前に計算した値です（精度の確かめには使いません）。</span>}
      {probability?.status === 'none' && <span className="ml-1">この日の確率の記録はありません（記録を始める前の日か、モデルが無かった日）。</span>}
      {probability?.status === 'no_table' && <span className="ml-1">確率の記録はまだありません（記録の表が作られる前です）。</span>}
      {probability?.status === 'error' && <span className="ml-1 text-[var(--color-text-primary)]">確率を読めませんでした（一覧はそのまま出しています）。</span>}
    </p>
  )
}
