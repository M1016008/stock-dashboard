'use client'

import type { CSSProperties } from 'react'
import { MarginBadges } from '@/components/ui/MarginBadges'
import type { StockMarginInfo } from '@/components/stock/tabs/types'

function fmtShares(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '---'
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}百万株`
  return `${Math.round(value).toLocaleString('ja-JP')}株`
}

function fmtChange(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '---'
  return `${value > 0 ? '+' : ''}${Math.round(value).toLocaleString('ja-JP')}株`
}

function MarginInfoCard({
  info,
  fallbackType,
  embedded = false,
}: {
  info: StockMarginInfo | null
  fallbackType?: string | null
  embedded?: boolean
}) {
  const latest = info?.latest
  const latestHistory = info?.history?.[0]
  return (
    <div
      className={embedded ? '' : 'card'}
      style={embedded ? marginEmbeddedStyle : { padding: '12px' }}
      data-margin-info
    >
      <div className={`flex items-start justify-between gap-2 ${embedded ? 'lg:justify-start lg:gap-3' : ''}`}>
        <div>
          <div className="text-[11px] font-semibold text-[var(--color-text-primary)]">信用取引(週次)</div>
          <div className="mt-0.5 text-[9px] font-medium text-[var(--color-text-tertiary)]">週次信用残</div>
        </div>
        <MarginBadges
          marginType={latest?.marginType ?? fallbackType}
          creditRatio={latest?.creditRatio ?? null}
          shortRatio={latest?.shortRatio ?? null}
          compact
        />
      </div>
      <div className={`mt-1.5 grid grid-cols-1 gap-x-6 gap-y-0 sm:grid-cols-2 ${embedded ? 'lg:grid-flow-col lg:grid-cols-3 lg:grid-rows-2 lg:*:justify-start! lg:[&>*>span:first-child]:min-w-[4em]' : ''}`}>
        <InfoLine label="基準週" value={latest?.asOfDate ?? latestHistory?.date ?? '---'} />
        <InfoLine label="信用倍率" value={latest?.creditRatio == null ? '---' : `${latest.creditRatio.toFixed(2)}倍`} />
        <InfoLine label="買残" value={fmtShares(latest?.longMargin ?? latestHistory?.longMargin)} />
        <InfoLine label="売残" value={fmtShares(latest?.shortMargin ?? latestHistory?.shortMargin)} />
        <InfoLine label="買残増減" value={fmtChange(latest?.longChange ?? latestHistory?.longChange)} />
        <InfoLine label="売残増減" value={fmtChange(latest?.shortChange ?? latestHistory?.shortChange)} />
      </div>
    </div>
  )
}

const marginEmbeddedStyle: CSSProperties = {
  minWidth: 0,
  borderTop: '1px solid var(--border-subtle)',
  paddingTop: '10px',
}

function InfoLine({ label, value }: { label: string; value: string }) {
  return (
    <div style={{
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      padding: '3px 0',
      gap: '8px',
    }}>
      <span style={{ fontSize: '10px', fontWeight: 500, color: 'var(--text-muted)' }}>{label}</span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', fontWeight: 600, color: 'var(--text-primary)', textAlign: 'right' }}>{value}</span>
    </div>
  )
}

export { MarginInfoCard }
