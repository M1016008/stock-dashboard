'use client'

import { fmtPct } from '@/components/stock/technical-view'
import type { PhysicsAnalysis } from '@/lib/ml/physics-analysis'

function statusColor(status: string | null | undefined) {
  if (status === '上昇加速' || status === '上昇継続' || status === '押し目形成' || status === '反発準備') return 'rgba(220, 38, 38, 0.08)'
  if (status === '下落加速' || status === '失速警戒') return 'rgba(37, 99, 235, 0.08)'
  if (status === '過熱注意') return 'rgba(245, 158, 11, 0.12)'
  return 'var(--surface-muted)'
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, background: 'white', padding: 8 }}>
      <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ marginTop: 3, fontSize: 12, fontWeight: 900, color: 'var(--text-primary)' }}>{value}</div>
    </div>
  )
}

/** emptyReason は analysis が無いときに「—」と並べる理由（SMA Dynamics のタブ。ML の部品は無いときに出さない） */
function PhysicsAnalysisPanel({ analysis, emptyReason }: { analysis: PhysicsAnalysis | null; emptyReason?: string }) {
  if (!analysis) {
    return (
      <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, background: 'var(--surface-muted)', padding: 10 }} data-physics-empty>
        <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--text-muted)' }}>物理ステータス</div>
        <div style={{ marginTop: 3, fontSize: 16, fontWeight: 900, color: 'var(--text-primary)' }}>—</div>
        {emptyReason && <p style={{ margin: '4px 0 0', fontSize: 12, lineHeight: 1.65, fontWeight: 700, color: 'var(--text-secondary)' }}>{emptyReason}</p>}
      </div>
    )
  }
  return (
    <div style={{
      border: '1px solid var(--border-subtle)',
      borderRadius: 8,
      background: statusColor(analysis.physicsStatus),
      padding: 10,
      display: 'grid',
      gap: 8,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--text-muted)' }}>物理ステータス</div>
          <div style={{ marginTop: 3, fontSize: 16, fontWeight: 900, color: 'var(--text-primary)' }}>{analysis.physicsStatus}</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'flex-end' }}>
          <span style={{ border: '1px solid var(--border-subtle)', borderRadius: 999, background: 'white', padding: '4px 8px', fontSize: 11, fontWeight: 800 }}>{analysis.momentumLabel}</span>
          <span style={{ border: '1px solid var(--border-subtle)', borderRadius: 999, background: 'white', padding: '4px 8px', fontSize: 11, fontWeight: 800 }}>{analysis.distanceLabel}</span>
          <span style={{ border: '1px solid var(--border-subtle)', borderRadius: 999, background: 'white', padding: '4px 8px', fontSize: 11, fontWeight: 800 }}>{analysis.pullbackVerdict}</span>
        </div>
      </div>
      <p style={{ margin: 0, fontSize: 12, lineHeight: 1.65, fontWeight: 700, color: 'var(--text-secondary)' }}>{analysis.summary}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(118px, 1fr))', gap: 6 }}>
        <MiniMetric label="5SMA速度" value={fmtPct(analysis.metrics.sma5Velocity5)} />
        <MiniMetric label="5SMA加速度" value={fmtPct(analysis.metrics.sma5Acceleration5)} />
        <MiniMetric label="5-25距離" value={fmtPct(analysis.metrics.gap5To25Pct)} />
        <MiniMetric label="距離変化" value={fmtPct(analysis.metrics.gap5To25Velocity5)} />
      </div>
      <div style={{ display: 'grid', gap: 4 }}>
        {analysis.watchPoints.map((point) => (
          <div key={point} style={{ fontSize: 11, lineHeight: 1.55, fontWeight: 700, color: 'var(--text-secondary)' }}>
            {point}
          </div>
        ))}
      </div>
    </div>
  )
}

export { PhysicsAnalysisPanel }
