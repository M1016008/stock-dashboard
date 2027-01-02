'use client'

import { useEffect, useState } from 'react'
import { BookmarkPlus, Trash2 } from 'lucide-react'
import { takeSavedConditionParam } from '@/components/explore/explore-links'

export type SavedView<T> = {
  id: string
  name: string
  value: T
  updatedAt: number
}

/** スクリーナーの保存（このブラウザの localStorage）。「保存した条件」の一覧も読む */
export const SCREENER_VIEW_STORAGE_KEYS = { jp: 'stockboard_jp_screener_views', us: 'stockboard_us_screener_views' } as const

function readStoredItems(storageKey: string): unknown[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function isSavedView(item: unknown): boolean {
  const view = item as Partial<SavedView<unknown>> | null
  return typeof view?.id === 'string' && typeof view.name === 'string' && view.value != null && typeof view.value === 'object'
}

/** 形の違う項目（手で変えた・途中まで書かれた）は除く。開いたときに当てて画面が落ちないように */
export function readSavedViews<T>(storageKey: string): Array<SavedView<T>> {
  return readStoredItems(storageKey).filter(isSavedView) as Array<SavedView<T>>
}

/** 読むときに除いた項目は消さずに後ろへ残す（保存・削除で消えないように） */
export function writeSavedViews<T>(storageKey: string, next: Array<SavedView<T>>) {
  const skipped = readStoredItems(storageKey).filter((item) => !isSavedView(item))
  window.localStorage.setItem(storageKey, JSON.stringify([...next, ...skipped]))
}

export function SavedViewManager<T>({
  storageKey,
  value,
  onApply,
  note,
}: {
  storageKey: string
  value: T
  onApply: (value: T) => void
  /** 保存の欄のすぐ下に小さい字で出す一言 */
  note?: string
}) {
  const [views, setViews] = useState<Array<SavedView<T>>>([])
  const [name, setName] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [notFound, setNotFound] = useState(false)

  useEffect(() => {
    const stored = readSavedViews<T>(storageKey)
    setViews(stored)
    // 「保存した条件」の一覧の「開く」（?saved=ビューの id）
    const requested = takeSavedConditionParam()
    const view = requested ? stored.find((item) => item.id === requested) : undefined
    if (view) {
      setSelectedId(view.id)
      onApply(view.value)
    } else if (requested) {
      setNotFound(true)
    }
    // onApply は開いたときに 1 回だけ使う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey])

  const persist = (next: Array<SavedView<T>>) => {
    setViews(next)
    writeSavedViews(storageKey, next)
  }

  const save = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    const existing = views.find((item) => item.name === trimmed)
    const nextView: SavedView<T> = {
      id: existing?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: trimmed,
      value,
      updatedAt: Date.now(),
    }
    persist([nextView, ...views.filter((item) => item.id !== nextView.id)].slice(0, 20))
    setSelectedId(nextView.id)
    setName('')
  }

  const remove = () => {
    if (!selectedId) return
    persist(views.filter((item) => item.id !== selectedId))
    setSelectedId('')
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {notFound && (
        <span role="status" className="w-full text-[11px] font-semibold text-[var(--color-price-up-strong)]">
          開こうとしたビューが見つかりませんでした（削除されたか、別のブラウザで保存したものです）。
        </span>
      )}
      <select
        value={selectedId}
        onChange={(event) => {
          const id = event.target.value
          setSelectedId(id)
          const selected = views.find((item) => item.id === id)
          if (selected) onApply(selected.value)
        }}
        className="h-8 min-w-[150px] border border-[var(--color-border-default)] bg-white px-2 text-[11px] font-bold"
        aria-label="保存済みビュー"
      >
        <option value="">保存済みビュー</option>
        {views.map((view) => (
          <option key={view.id} value={view.id}>{view.name}</option>
        ))}
      </select>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            save()
          }
        }}
        placeholder="ビュー名"
        className="h-8 w-[130px] border border-[var(--color-border-default)] px-2 text-[11px] font-semibold"
      />
      <button
        type="button"
        onClick={save}
        disabled={!name.trim()}
        className="inline-flex h-8 w-8 items-center justify-center border border-[var(--color-brand-700)] bg-[var(--color-brand-700)] text-white disabled:cursor-not-allowed disabled:opacity-40"
        title="現在の条件を保存"
        aria-label="現在の条件を保存"
      >
        <BookmarkPlus size={14} />
      </button>
      <button
        type="button"
        onClick={remove}
        disabled={!selectedId}
        className="inline-flex h-8 w-8 items-center justify-center border border-[var(--color-border-default)] bg-white text-[var(--color-text-tertiary)] disabled:cursor-not-allowed disabled:opacity-40"
        title="選択したビューを削除"
        aria-label="選択したビューを削除"
      >
        <Trash2 size={14} />
      </button>
      {note && <span className="w-full text-[10px] leading-4 text-[var(--color-text-tertiary)]">{note}</span>}
    </div>
  )
}
