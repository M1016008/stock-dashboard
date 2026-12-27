// components/hex/SixStageCircleMock.tsx
// モック準拠: 6 ステージの大きなカード並び (角丸 8px、padding 12/10、Stage N + ステージ名 + 大数字 + サブ)

import { getStageCircle, type Timescale } from '@/lib/queries/hex'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { STAGE_BG_COLORS, STAGE_INK } from '@/lib/stage-colors'
import type { UniverseFilterValue } from '@/lib/market-universe'

export async function SixStageCircleMock({
  timescale,
  universe = null,
  asOfDate = null,
}: {
  timescale: Timescale
  universe?: UniverseFilterValue
  asOfDate?: string | null
}) {
  const rows = await getStageCircle(timescale, universe, asOfDate)
  const total = rows.reduce((a, r) => a + r.count, 0)
  if (total === 0) {
    return <div className="sb-card sb-card-pad sb-t" style={{ textAlign: 'center', fontSize: 12 }}>ステージ分布データなし</div>
  }
  return (
    <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
      {rows.map(r => {
        const pct = total > 0 ? (r.count / total) * 100 : 0
        const diffSign = r.diff > 0 ? '+' : r.diff < 0 ? '' : '±'
        return (
          <div
            key={r.stage}
            style={{
              background: STAGE_BG_COLORS[r.stage],
              color: STAGE_INK[r.stage],
              borderRadius: 8,
              padding: '12px 10px',
            }}
          >
            <div style={{ fontSize: 11, marginBottom: 4 }}>Stage {r.stage}</div>
            <div style={{ fontSize: 13, fontWeight: 500, lineHeight: 1.2, marginBottom: 8 }}>
              {STAGE_LABELS[r.stage]}
            </div>
            <div
              style={{
                fontSize: 22,
                fontWeight: 500,
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: 0,
                lineHeight: 1,
              }}
            >
              {r.count.toLocaleString()}
            </div>
            <div
              style={{
                fontSize: 10,
                marginTop: 3,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {pct.toFixed(1)}% · 先週比 {diffSign}{r.diff.toLocaleString()}
            </div>
          </div>
        )
      })}
    </div>
  )
}
