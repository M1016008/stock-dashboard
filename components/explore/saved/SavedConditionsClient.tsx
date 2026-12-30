'use client'

// components/explore/saved/SavedConditionsClient.tsx
// 「銘柄探索 › 保存した条件」。今ある 3 つの保存を 1 つの一覧で見せ、「開く」でその条件を入れた画面へ移る（?saved=）。
// 新しい表は作らない。読むだけで、保存・変更・削除は各画面で行う（友人向けの閲覧でも同じ見え方になる）。

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ExploreNav } from '@/components/explore/ExploreNav'
import { savedConditionHref, savedConditionScreenHref, type SavedConditionKind } from '@/components/explore/explore-links'
import { PageTitle } from '@/components/layout/PageTitle'
import { Notice } from '@/components/ui/EmptyState'
import { SCREENER_VIEW_STORAGE_KEYS, readSavedViews } from '@/components/ui/SavedViewManager'
import { timeframeLabel } from '@/components/us/trigger-discovery/usTriggerDiscoveryShared'
import type { SavedScreenDefinitionContract } from '@/lib/screener-evaluation'
import { SAVED_TRIGGER_CONTRACT_VERSION, type SavedTriggerListResponse } from '@/lib/trigger-definition'
import { triggerDiscoveryApiUrl } from '@/lib/trigger-discovery-contract'

interface SavedRow { id: string; name: string; detail: string }
type Section = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; rows: SavedRow[] }

function day(value: string | number): string {
  if (typeof value === 'string') return value.slice(0, 10)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-store', signal })
  const body = await response.json().catch(() => null) as { message?: string } | null
  if (!response.ok) throw new Error(body?.message ?? '保存した条件を読み込めませんでした。')
  return body
}

function screenRows(body: unknown): SavedRow[] {
  const definitions = (body as { definitions?: SavedScreenDefinitionContract[] } | null)?.definitions
  if (!Array.isArray(definitions)) throw new Error('統合スクリーナーの保存条件の形が想定と違います。')
  return definitions.map((definition) => {
    const latest = definition.latestEvaluation
    return {
      id: definition.id,
      name: definition.name,
      detail: `条件 ${definition.state.conditions.length} 件 · ${latest
        ? `${latest.asOf} の評価で ${latest.matchedCount} 銘柄（NEW ${latest.newCount}・OUT ${latest.outCount}）`
        : 'まだ評価していません'}`,
    }
  })
}

function triggerRows(body: unknown): SavedRow[] {
  const list = body as SavedTriggerListResponse | null
  if (!list || !Array.isArray(list.definitions)) throw new Error('保存済みTriggerの形が想定と違います。')
  if (list.contractVersion !== SAVED_TRIGGER_CONTRACT_VERSION) throw new Error('保存済みTriggerの契約バージョンが一致しません。')
  return list.definitions.map((definition) => {
    const { timeframe, triggerCore } = definition.evaluationConfig
    return {
      id: definition.id,
      name: definition.name,
      detail: `${timeframeLabel(timeframe)} MA ${triggerCore.ma1Period}・${triggerCore.ma2Period} · 更新 ${day(definition.updatedAt)}`,
    }
  })
}

const TITLES: Record<SavedConditionKind, { title: string; note: string }> = {
  screener: { title: 'スクリーナーのビュー', note: 'このブラウザに保存したビューです。ほかの端末には出ません。' },
  screen: { title: '統合スクリーナー', note: '毎日の評価（NEW・STAY・OUT）つきの保存条件です。' },
  trigger: { title: '条件トリガー', note: '通知の設定は条件トリガーの画面で変えます。' },
}

export function SavedConditionsClient({ area }: { area: 'jp' | 'us' }) {
  const [screener, setScreener] = useState<Section>({ status: 'loading' })
  const [screens, setScreens] = useState<Section>({ status: 'loading' })
  const [triggers, setTriggers] = useState<Section>({ status: 'loading' })

  useEffect(() => {
    const views = readSavedViews(SCREENER_VIEW_STORAGE_KEYS[area])
      .filter((view) => typeof view?.id === 'string' && typeof view.name === 'string')
    setScreener({ status: 'ready', rows: views.map((view) => ({ id: view.id, name: view.name, detail: `保存 ${day(view.updatedAt)}` })) })
    const controller = new AbortController()
    const load = (url: string, toRows: (body: unknown) => SavedRow[], set: (section: Section) => void) => {
      set({ status: 'loading' })
      getJson(url, controller.signal)
        .then((body) => set({ status: 'ready', rows: toRows(body) }))
        .catch((error: unknown) => {
          if (!controller.signal.aborted) set({ status: 'error', message: error instanceof Error ? error.message : String(error) })
        })
    }
    // 統合スクリーナーは日本株だけ
    if (area === 'jp') load('/api/integrated-screener/saved', screenRows, setScreens)
    load(triggerDiscoveryApiUrl('saved', area === 'us' ? 'US' : 'JP'), triggerRows, setTriggers)
    return () => controller.abort()
  }, [area])

  const sections: Array<{ kind: SavedConditionKind; section: Section }> = [
    { kind: 'screener', section: screener },
    ...(area === 'jp' ? [{ kind: 'screen' as const, section: screens }] : []),
    { kind: 'trigger', section: triggers },
  ]

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <PageTitle
        eyebrow="銘柄探索"
        title="保存した条件"
        subtitle="スクリーナー・条件トリガーで保存した条件の一覧です。「開く」でその条件を入れた画面へ移ります。保存・変更・削除はそれぞれの画面で行います。"
        badge={area === 'us' ? 'US' : undefined}
      >
        <ExploreNav tab="saved" area={area} />
      </PageTitle>

      {sections.map(({ kind, section }) => {
        const { title, note } = TITLES[kind]
        return (
          <section key={kind} aria-labelledby={`saved-${kind}`} className="min-w-0 rounded-[6px] border border-[var(--color-border-default)] bg-white">
            <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-[var(--color-border-soft)] px-3 py-2">
              <h2 id={`saved-${kind}`} className="text-[13px] font-bold text-[var(--color-text-primary)]">
                {title}
                {section.status === 'ready' && <span className="ml-2 text-[11px] font-semibold text-[var(--color-text-tertiary)]">{section.rows.length} 件</span>}
              </h2>
              <p className="text-[11px] text-[var(--color-text-tertiary)]">{note}</p>
            </header>
            {section.status === 'loading' && <p role="status" className="px-3 py-3 text-[12px] text-[var(--color-text-tertiary)]">読み込んでいます…</p>}
            {section.status === 'error' && (
              <div className="p-3"><Notice tone="error" title={`${title}の保存を読み込めませんでした`}>{section.message}</Notice></div>
            )}
            {section.status === 'ready' && section.rows.length === 0 && (
              <p className="px-3 py-3 text-[12px] text-[var(--color-text-secondary)]">
                保存した条件はありません。
                <Link href={savedConditionScreenHref(kind, area)} prefetch={false} className="font-semibold text-[var(--color-brand-700)] underline">{title}の画面</Link>
                で保存できます。
              </p>
            )}
            {section.status === 'ready' && section.rows.length > 0 && (
              <ul className="divide-y divide-[var(--color-border-soft)]">
                {section.rows.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]">{row.name}</div>
                      <div className="text-[11px] text-[var(--color-text-tertiary)]">{row.detail}</div>
                    </div>
                    <Link
                      href={savedConditionHref(kind, area, row.id)}
                      prefetch={false}
                      className="btn shrink-0"
                      data-size="sm"
                      aria-label={`「${row.name}」を開く`}
                    >
                      開く
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}
