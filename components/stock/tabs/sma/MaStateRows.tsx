'use client'

import {
  angleDirectionArrow,
  angleDirectionColor,
  angleDirectionLabel,
  buildMaFieldInsight,
  fmtDeg,
  MA_FIELD_THRESHOLD_DEG,
  maAngleSet,
  maFieldInputs,
  previousMomentumRow,
  type MaAngleSet,
  type StageEntry,
} from '@/components/stock/technical-view'
import type { PhysicalMomentumResponse } from '@/components/stock/tabs/types'
import type { StockTabRead } from '@/components/stock/tabs/useStockTabData'
import { SheetRow } from '@/components/stock/tabs/shared'

type PriceVsMa = { label: string; position: 'above' | 'below' | 'equal' | null }

/** 終値と 5・25・75・300日MA の位置（最初の画面の 6ステージの最新行の MA 値）。表と要点で使う */
function priceVsMaRows(latestStage: StageEntry | null): PriceVsMa[] {
  const stageClose = latestStage?.close ?? null
  return latestStage && stageClose != null && Number.isFinite(stageClose)
    ? ([
      ['5日', latestStage.ma_5],
      ['25日', latestStage.ma_25],
      ['75日', latestStage.ma_75],
      ['300日', latestStage.ma_300],
    ] as const).map(([label, ma]) => ({
      label,
      position: ma == null || !Number.isFinite(ma)
        ? null
        : stageClose > ma ? 'above' as const : stageClose < ma ? 'below' as const : 'equal' as const,
    }))
    : []
}

/** SMA Dynamics の「現在の状態」「MA」の 2 行（今の概要の判断シートの上の 2 行。中身は今のまま） */
function MaStateRows({
  ticker,
  physicalRead,
  latestStage,
  stageLoading,
}: {
  ticker: string
  physicalRead: StockTabRead<PhysicalMomentumResponse>
  /** 画面で 1 回読んだ /api/stage-history の最新の 1 行（最初の画面の 6ステージと同じ） */
  latestStage: StageEntry | null
  stageLoading: boolean
}) {
  const physical = physicalRead.data
  const physicalLoading = physicalRead.loading
  const combinedLoading = stageLoading || physicalLoading
  const latestPhysical = physical?.latest ?? null
  const field = latestPhysical ? buildMaFieldInsight(latestPhysical, previousMomentumRow(physical)) : null
  const angles = latestPhysical ? maAngleSet(latestPhysical) : null
  const fieldInputs = angles ? maFieldInputs(angles) : null
  const priceVsMa = priceVsMaRows(latestStage)
  const stateLoading = physicalLoading && !latestPhysical

  const rowId = ticker.replace(/[^a-zA-Z0-9_-]/g, '-')

  return (
    <div className="card" style={{ padding: '12px' }}>
      <div className="@container min-w-0" data-overview-current-state>
        <SheetRow label="現在の状態" note={latestPhysical?.date ? `MA力場 ${latestPhysical.date}` : 'MA力場'}>
          <div className="grid gap-x-6 gap-y-1 xl:@[42rem]:grid-cols-[minmax(13rem,auto)_minmax(0,1fr)] xl:@[42rem]:items-baseline">
            <p
              id={`overview-current-state-${rowId}`}
              className="m-0 text-[22px] font-black leading-tight"
              style={{ color: field?.color ?? 'var(--color-text-tertiary)' }}
            >
              {field?.label ?? (stateLoading ? '読み込み中' : 'MA力場未判定')}
            </p>
            {fieldInputs && (
              <p className="m-0 text-[12px] font-medium leading-5 text-[var(--color-text-secondary)]">
                4本のMAのうち±{MA_FIELD_THRESHOLD_DEG}°超で上向き<b className="font-mono tabular-nums">{fieldInputs.up}</b>本・下向き<b className="font-mono tabular-nums">{fieldInputs.down}</b>本。
                短期平均<b className="font-mono tabular-nums" style={{ color: angleDirectionColor(fieldInputs.shortAvg) }}>{fmtDeg(fieldInputs.shortAvg)}</b>、
                長期平均<b className="font-mono tabular-nums" style={{ color: angleDirectionColor(fieldInputs.longAvg) }}>{fmtDeg(fieldInputs.longAvg)}</b>
                {field?.spreadChangeDeg != null && (
                  <>。角度幅は前回比<b className="font-mono tabular-nums">{fmtDeg(field.spreadChangeDeg)}</b>({field.spreadChangeDeg > 0 ? '広がる' : field.spreadChangeDeg < 0 ? '狭まる' : '変わらず'})</>
                )}
              </p>
            )}
          </div>
        </SheetRow>

        <SheetRow label="MA" note="短期 → 長期">
          <table className="w-full max-w-[720px] table-fixed border-collapse text-left" aria-label="移動平均線の傾きと終値の位置(短期→長期)">
            <thead>
              <tr className="border-b border-[var(--color-border-soft)]">
                <th scope="col" className="w-10 pb-1 sm:w-14"><span className="sr-only">項目</span></th>
                {MA_SHEET_COLUMNS.map(({ heading }) => (
                  <th key={heading} scope="col" className="pb-1 pr-2 text-[11px] font-bold text-[var(--color-text-tertiary)]">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row" className="py-1.5 text-[11px] font-bold text-[var(--color-text-tertiary)]">傾き</th>
                {MA_SHEET_COLUMNS.map(({ angleKey, angleLabel }) => {
                  const deg = angles?.[angleKey] ?? null
                  const color = angleDirectionColor(deg)
                  return (
                    <td key={angleKey} className="py-1.5 pr-2" title={`${angleLabel} ${angleDirectionLabel(deg)}${deg == null ? '' : ` ${deg.toFixed(1)}°`}`}>
                      <span className="inline-flex items-baseline gap-0.5 whitespace-nowrap font-mono text-[12px] font-bold tabular-nums xl:text-[13px]" style={{ color }}>
                        <span aria-hidden="true" className="text-[11px]">{angleDirectionArrow(deg)}</span>
                        <span className="sr-only">{angleLabel} {angleDirectionLabel(deg)} </span>
                        {deg == null ? '—' : fmtDeg(deg)}
                      </span>
                    </td>
                  )
                })}
              </tr>
              <tr className="border-t border-[var(--color-border-soft)]">
                <th scope="row" className="py-1.5 text-[11px] font-bold text-[var(--color-text-tertiary)]">終値</th>
                {priceVsMa.length === 0 ? (
                  <td colSpan={4} className="py-1.5 text-[11px] font-semibold text-[var(--color-text-tertiary)]">{combinedLoading ? '読み込み中' : '未取得'}</td>
                ) : priceVsMa.map(({ label, position }) => (
                  <td
                    key={label}
                    className="py-1.5 pr-2"
                    title={`終値は${label}MAの${position === 'above' ? '上' : position === 'below' ? '下' : position === 'equal' ? '同値' : '—'}`}
                  >
                    <b
                      className="text-[13px] font-bold"
                      style={{ color: position === 'above' ? 'var(--price-up)' : position === 'below' ? 'var(--price-down)' : 'var(--color-text-tertiary)' }}
                    >
                      <span className="sr-only">{label}MAの</span>
                      {position === 'above' ? '上' : position === 'below' ? '下' : position === 'equal' ? '同値' : '—'}
                    </b>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          <p className="m-0 mt-1 text-[10px] font-medium leading-4 text-[var(--color-text-tertiary)]">
            傾きは5・25・75・200MA、終値の位置は5・25・75・300日MA(長期列のみ期間が異なる)
          </p>
        </SheetRow>
      </div>
    </div>
  )
}

/** 傾き(physical のMA角度)と終値の位置(stage-history のMA値)を同じ列で読む列定義。長期列だけ両者の期間が異なる */
const MA_SHEET_COLUMNS: Array<{ heading: string; angleKey: keyof MaAngleSet; angleLabel: string }> = [
  { heading: '5日', angleKey: 'ma5', angleLabel: '5MA' },
  { heading: '25日', angleKey: 'ma25', angleLabel: '25MA' },
  { heading: '75日', angleKey: 'ma75', angleLabel: '75MA' },
  { heading: '長期', angleKey: 'ma200', angleLabel: '200MA' },
]

export { MaStateRows, priceVsMaRows }
export type { PriceVsMa }
