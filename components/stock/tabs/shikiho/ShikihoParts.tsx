'use client'

import { BookOpenText } from 'lucide-react'
import type { ShikihoInfo } from '@/components/stock/tabs/types'

/** 会社四季報。part は財務のタブの「四季報の数字」（metrics）か、決算・材料のタブの記事（articles）か。どちらもたたんだ中に置く */
function ShikihoOverviewSection({
  info,
  loading,
  part,
}: {
  info: ShikihoInfo | null
  loading: boolean
  part: 'metrics' | 'articles'
}) {
  const profile = info?.profile ?? null

  if (!profile) {
    return (
      <section className="flex min-h-20 items-center justify-center px-4 text-center">
        <div aria-live="polite" className="flex items-center gap-3">
          <BookOpenText className="text-[var(--color-text-tertiary)]" size={18} aria-hidden="true" />
          <div className="text-left">
            <div className="text-[12px] font-semibold text-[var(--color-text-primary)]">
              {loading ? '会社四季報を読み込んでいます' : '会社四季報は未収録です'}
            </div>
            {!loading && (
              <div className="mt-1 text-[10px] font-medium text-[var(--color-text-tertiary)]">
                次回の四季報CSV同期時に更新されます
              </div>
            )}
          </div>
        </div>
      </section>
    )
  }

  const metrics = [
    { label: '予想PER', value: formatShikihoMultiple(profile.forecastPer) },
    { label: '実績PBR', value: formatShikihoMultiple(profile.actualPbr) },
    { label: '予想ROE', value: formatShikihoPercent(profile.forecastRoe) },
    { label: '配当利回り', value: formatShikihoPercent(profile.dividendYield) },
  ]

  return (
    <section>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpenText size={14} className="shrink-0 text-[var(--color-brand-700)]" aria-hidden="true" />
          <h3 className="text-[13px] font-bold text-[var(--color-text-primary)]">会社四季報</h3>
          <span className="text-[10px] font-normal text-[var(--color-text-tertiary)]">
            {info?.source ?? '会社四季報CSV'}
          </span>
        </div>
        <dl className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[var(--color-text-tertiary)]">
          <div className="flex items-center gap-1.5">
            <dt>収録号</dt>
            <dd className="font-semibold text-[var(--color-text-primary)]">{profile.issueLabel ?? '---'}</dd>
          </div>
          <div className="flex items-center gap-1.5">
            <dt>発売日</dt>
            <dd className="font-semibold text-[var(--color-text-primary)]">{profile.releaseDate ?? '---'}</dd>
          </div>
        </dl>
      </header>

      {/* 特色（会社概要）・連結事業は、画面の上の「銘柄の概要」の 2 段目へ移した（③ S1） */}
      <div className="mt-2.5">
        {part === 'metrics' ? <section aria-labelledby="shikiho-metrics-title">
          <div className="flex items-center justify-between gap-3">
            <h4 id="shikiho-metrics-title" className="text-[11px] font-bold text-[var(--color-text-secondary)]">四季報サマリー</h4>
            <span className="text-[9px] font-medium text-[var(--color-text-tertiary)]">現在情報</span>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 rounded-[6px] bg-[var(--color-surface-subtle)] px-3 py-2 sm:mt-2 sm:gap-x-5 sm:gap-y-2 sm:py-2.5">
            {metrics.map((metric) => (
              <div key={metric.label} className="flex min-w-0 items-baseline justify-between gap-2 py-1">
                <div className="truncate text-[10px] font-medium text-[var(--color-text-tertiary)]">{metric.label}</div>
                <div className="shrink-0 font-mono text-[14px] font-bold leading-none text-[var(--color-text-primary)]">{metric.value}</div>
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--color-text-tertiary)]">上の要点（決算短信などから計算した値）と名前が同じで出どころが違い、値が少し違うことがある</p>
        </section> : <section aria-labelledby="shikiho-outlook-title">
          <h4 id="shikiho-outlook-title" className="text-[11px] font-bold text-[var(--color-text-secondary)]">業績展望・注目点</h4>
          <div className="mt-1.5 border-t border-[var(--color-border-soft)]">
            <ShikihoArticle headline={profile.headline1} description={profile.description1} />
            <ShikihoArticle headline={profile.headline2} description={profile.description2} bordered />
          </div>
        </section>}
      </div>
    </section>
  )
}

function ShikihoArticle({
  headline,
  description,
  bordered = false,
}: {
  headline: string | null
  description: string | null
  bordered?: boolean
}) {
  return (
    <article className={`min-w-0 py-2 sm:py-2.5 ${bordered ? 'border-t border-[var(--color-border-soft)]' : ''}`}>
      <h5 className="text-[12px] font-bold leading-5 text-[var(--color-text-primary)] sm:text-[13px]">{headline ?? '---'}</h5>
      <p className="mt-1 whitespace-pre-wrap text-[11px] font-normal leading-[1.6] text-[var(--color-text-secondary)] sm:text-[12px] sm:leading-[1.7]">
        {description ?? '---'}
      </p>
    </article>
  )
}

function formatShikihoMultiple(value: number | null): string {
  return value == null || !Number.isFinite(value) ? '---' : `${value.toFixed(2)}倍`
}

function formatShikihoPercent(value: number | null): string {
  return value == null || !Number.isFinite(value) ? '---' : `${value.toFixed(2)}%`
}

export { ShikihoOverviewSection }
