'use client'

// 売買代金（直近 20 営業日の「終値 × 出来高」の平均）の区切りで切り替えるタブ。
// 区切りと「自分で設定」の読み方は lib/turnover-bands.ts。どの画面でも URL の値 1 つで選ぶ。

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'
import {
  customTurnoverIdFromInput,
  TURNOVER_BANDS,
  TURNOVER_DEFAULT_ID,
  TURNOVER_INPUT_UNIT,
  type TurnoverCounts,
  type TurnoverMarket,
  type TurnoverSelection,
} from '@/lib/turnover-bands'

/** 自分で設定した下限・上限（入力のままの文字列）を、市場ごとにこのブラウザへ覚えておく。画面をまたいで同じ値を使う */
const TURNOVER_STORAGE_KEY = 'stockboard.turnover-custom.v1'

type StoredTurnover = Partial<Record<TurnoverMarket, { min: string; max: string }>>

function readStoredTurnover(): StoredTurnover {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(TURNOVER_STORAGE_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed as StoredTurnover : {}
  } catch {
    return {}
  }
}

const INPUT_CLASS =
  'h-8 w-28 min-w-0 rounded-[4px] border border-[var(--color-border-default)] bg-white px-2 text-[12px] font-semibold text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-brand-500)]'

export function TurnoverTabs({
  market,
  selection: currentSelection,
  counts,
  countLabel,
  hrefFor,
}: {
  market: TurnoverMarket
  /** 今選んでいる範囲。無ければ「すべて」 */
  selection?: TurnoverSelection
  counts?: TurnoverCounts
  /** タブの数字が何の数か（例: 「上昇候補」「銘柄」） */
  countLabel: string
  /** 区切りの id（「すべて」は null）を選んだときの URL */
  hrefFor: (id: string | null) => string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const bands = TURNOVER_BANDS[market]
  const selection = currentSelection ?? bands[0]
  const unit = TURNOVER_INPUT_UNIT[market]
  const [customOpen, setCustomOpen] = useState(selection.custom)
  const [minText, setMinText] = useState('')
  const [maxText, setMaxText] = useState('')
  const [invalid, setInvalid] = useState(false)

  // 表示中が自分で設定した範囲ならその値、そうでなければ覚えている値を入れる（localStorage は描画の後に読む）
  useEffect(() => {
    const stored = readStoredTurnover()[market]
    setMinText(selection.custom ? String(selection.min / unit.value) : stored?.min ?? '')
    setMaxText(selection.custom ? (selection.max == null ? '' : String(selection.max / unit.value)) : stored?.max ?? '')
    setCustomOpen(selection.custom)
    setInvalid(false)
  }, [market, selection.custom, selection.max, selection.min, unit.value])

  const applyCustom = (min: string, max: string) => {
    const id = customTurnoverIdFromInput(market, min, max)
    setInvalid(id == null)
    if (id == null) return
    try {
      window.localStorage.setItem(TURNOVER_STORAGE_KEY, JSON.stringify({ ...readStoredTurnover(), [market]: { min: min.trim(), max: max.trim() } }))
    } catch {
      // 覚えられなくても、この表示には使える
    }
    startTransition(() => router.push(hrefFor(id), { scroll: false }))
  }

  const tabClass = (active: boolean) => `inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[3px] px-2.5 text-[12px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-brand-500)] ${active ? 'bg-[var(--color-brand-900)] text-white' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-brand-800)]'}`
  const count = (value: number | undefined) => (
    <span className="font-mono text-[11px] font-semibold tabular-nums opacity-80">{value == null ? '' : value.toLocaleString('ja-JP')}</span>
  )

  return (
    <div className="border-b border-[var(--color-border-soft)] py-3">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-[10px] font-semibold text-[var(--color-text-tertiary)]">
        <span>売買代金 — 直近20営業日の「終値 × 出来高」の平均。数字はその範囲の{countLabel}の数</span>
        {counts && (
          <span className="tabular-nums">
            対象 <span className="font-mono font-bold text-[var(--color-text-primary)]">{counts.selected.toLocaleString('ja-JP')}</span>件
            {' '}· 売買代金で除いた{countLabel} <span className="font-mono font-bold text-[var(--color-text-primary)]">{(counts.total - counts.selected).toLocaleString('ja-JP')}</span>件
          </span>
        )}
      </div>
      <nav aria-label="売買代金" className="flex overflow-x-auto rounded-[4px] border border-[var(--color-border-default)] p-0.5">
        {bands.map((band) => {
          const active = !selection.custom && selection.id === band.id
          return (
            <Link
              key={band.id}
              href={hrefFor(band.id === TURNOVER_DEFAULT_ID ? null : band.id)}
              prefetch={false}
              scroll={false}
              aria-current={active ? 'true' : undefined}
              className={tabClass(active)}
            >
              {band.label}
              {count(counts?.bands[band.id])}
            </Link>
          )
        })}
        <button
          type="button"
          aria-pressed={selection.custom}
          aria-expanded={customOpen}
          onClick={() => {
            setCustomOpen(true)
            const stored = readStoredTurnover()[market]
            if (!selection.custom && stored) applyCustom(stored.min, stored.max)
          }}
          className={tabClass(selection.custom)}
        >
          自分で設定
          {selection.custom && <span className="font-normal">{selection.label}</span>}
          {selection.custom && count(counts?.selected)}
        </button>
      </nav>
      {customOpen && (
        <form
          className="mt-2 flex flex-wrap items-end gap-2 text-[10px] font-semibold text-[var(--color-text-tertiary)]"
          onSubmit={(event) => {
            event.preventDefault()
            applyCustom(minText, maxText)
          }}
        >
          <label className="grid min-w-0 gap-0.5">
            下限 ({unit.label})
            <input type="number" inputMode="decimal" min={0} step="any" value={minText} onChange={(event) => setMinText(event.target.value)} placeholder="0" className={INPUT_CLASS} />
          </label>
          <label className="grid min-w-0 gap-0.5">
            上限 ({unit.label}・空欄は上限なし)
            <input type="number" inputMode="decimal" min={0} step="any" value={maxText} onChange={(event) => setMaxText(event.target.value)} placeholder="上限なし" className={INPUT_CLASS} />
          </label>
          <button
            type="submit"
            disabled={pending}
            className="inline-flex h-8 items-center rounded-[4px] border border-[var(--color-border-default)] bg-white px-3 text-[12px] font-bold text-[var(--color-brand-800)] transition-colors hover:border-[var(--color-brand-500)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-60"
          >
            {pending ? '読み込み中…' : 'この範囲で表示'}
          </button>
          <span role={invalid ? 'alert' : undefined} className={invalid ? 'text-[var(--color-price-down)]' : ''}>
            {invalid ? '下限は 0 以上、上限は下限より大きくしてください。' : '下限・上限はこのブラウザに覚えておきます。'}
          </span>
        </form>
      )}
    </div>
  )
}
