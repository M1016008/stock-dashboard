// 日足ステージの推移（日足A）の細い帯。チャート（CandlestickChart）の足の位置に合わせて描く（③ S2）。
// 色は lib/stage-colors.ts の濃い色（決まりの「帯」の色）、呼び名は lib/hex-stage.ts の STAGE_LABELS。

import type { ChartTimeScaleLayout } from '@/components/charts/CandlestickChart'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { STAGE_BORDER_COLORS } from '@/lib/stage-colors'
import { buildStageBandSegments } from '@/lib/stock-first-screen'

const BAND_HEIGHT = 10

export function DailyStageBand({
  entries,
  layout,
}: {
  entries: ReadonlyArray<{ date: string; stage: number | null }>
  layout: ChartTimeScaleLayout | null
}) {
  // チャートの足の位置が分かるまでは高さだけ取っておく（読み込みで下の行が動かないように）
  if (!layout || layout.plotWidth <= 0) return <div style={{ height: BAND_HEIGHT }} aria-hidden="true" />
  const segments = buildStageBandSegments(entries, layout)
  return (
    <svg
      width={layout.plotWidth}
      height={BAND_HEIGHT}
      viewBox={`0 0 ${layout.plotWidth} ${BAND_HEIGHT}`}
      role="img"
      aria-label="日足ステージの推移（日足A）"
      className="block max-w-full"
      data-daily-stage-band
    >
      <rect x={0} y={0} width={layout.plotWidth} height={BAND_HEIGHT} fill="var(--color-surface-subtle)" />
      {segments.map((segment) => (
        <rect key={segment.startDate} x={segment.x} y={0} width={segment.width} height={BAND_HEIGHT} fill={STAGE_BORDER_COLORS[segment.stage]}>
          <title>{`${segment.stage} ${STAGE_LABELS[segment.stage]} ${segment.startDate}〜${segment.endDate}`}</title>
        </rect>
      ))}
    </svg>
  )
}
