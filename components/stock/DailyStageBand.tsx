// ステージの帯（日足A）。チャート（CandlestickChart）の足の位置に合わせて描く（③ S2）。
// 色は lib/stage-colors.ts の濃い色（決まりの「帯」の色）、呼び名は lib/hex-stage.ts の STAGE_LABELS。

import { useId } from 'react'
import type { ChartTimeScaleLayout } from '@/components/charts/CandlestickChart'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { STAGE_CHIP_COLORS } from '@/lib/stage-colors'
import { buildStageBandSegments } from '@/lib/stock-first-screen'

const BAND_HEIGHT = 10

export function DailyStageBand({
  entries,
  layout,
}: {
  entries: ReadonlyArray<{ date: string; stage: number | null }>
  layout: ChartTimeScaleLayout | null
}) {
  const noneId = `stage-none-${useId().replace(/:/g, '')}`
  // チャートの足の位置が分かるまでは高さだけ取っておく（読み込みで下の行が動かないように）
  if (!layout || layout.plotWidth <= 0) return <div style={{ height: BAND_HEIGHT }} aria-hidden="true" />
  const segments = buildStageBandSegments(entries, layout)
  return (
    <svg
      width={layout.plotWidth}
      height={BAND_HEIGHT}
      viewBox={`0 0 ${layout.plotWidth} ${BAND_HEIGHT}`}
      role="img"
      aria-label="ステージの帯（日足A）"
      className="block max-w-full"
      data-daily-stage-band
    >
      {/* 記録なし・未判定は白い地に薄い斜線（globals.css の .stage-none と同じ形） */}
      <defs>
        <pattern id={noneId} width={4} height={4} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width={4} height={4} fill="white" />
          <rect width={1} height={4} fill="var(--stage-none-line)" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={layout.plotWidth} height={BAND_HEIGHT} fill={`url(#${noneId})`} />
      {segments.map((segment) => (
        <rect key={segment.startDate} x={segment.x} y={0} width={segment.width} height={BAND_HEIGHT} fill={STAGE_CHIP_COLORS[segment.stage]?.bg}>
          <title>{`${segment.stage} ${STAGE_LABELS[segment.stage]} ${segment.startDate}〜${segment.endDate}`}</title>
        </rect>
      ))}
    </svg>
  )
}
