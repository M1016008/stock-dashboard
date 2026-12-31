'use client'
// components/market/MarketJpMovers.tsx
// 日本株の値上がり率・値下がり率の上位 5（計画 05 の 1-5）。今ある GET /api/screener の並べ替え（sort=changePercent）を読むだけ。
// 一覧の控えがある API なので、画面を開いた後に読む（ページの表示を待たせない）。

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { changeToneClass, formatChangePct } from '@/lib/table-format'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const COUNT = 5

type MoverRow = { ticker: string; name: string; changePercent: number | null }
type MoverState = { status: 'loading' } | { status: 'failed' } | { status: 'ok'; upDate: string | null; downDate: string | null; up: MoverRow[]; down: MoverRow[] }

export function marketJpMoverUrl(dir: 'asc' | 'desc'): string {
  return `/api/screener?sort=changePercent&dir=${dir}&limit=${COUNT}`
}

/** 2 つの一覧の日。読む間に日が替わって違う日になったら、両方を書く（Codex M1 1 周目） */
export function marketJpMoverDateText(upDate: string | null, downDate: string | null): string {
  const tail = '全銘柄から（売買代金の下限なし）'
  if (upDate && downDate && upDate !== downDate) return `値上がりは ${upDate}、値下がりは ${downDate} の終値（読む間に日が替わった）。${tail}`
  const date = upDate ?? downDate
  return date ? `${date} の終値。${tail}` : tail
}

export function pickRows(body: unknown): { date: string | null; rows: MoverRow[] } {
  const value = (typeof body === 'object' && body !== null ? body : {}) as { date?: unknown; results?: unknown }
  const rows = Array.isArray(value.results) ? value.results : []
  return {
    date: typeof value.date === 'string' ? value.date : null,
    rows: rows
      // 形の違う行（null など）は外し、読める行は残す（Codex M1 1 周目）
      .filter((row): row is Partial<MoverRow> => typeof row === 'object' && row !== null)
      .filter((row): row is MoverRow => typeof row.ticker === 'string' && typeof row.name === 'string')
      .map((row) => ({ ticker: row.ticker, name: row.name, changePercent: typeof row.changePercent === 'number' ? row.changePercent : null }))
      .filter((row) => row.changePercent != null)
      .slice(0, COUNT),
  }
}

function List({ title, rows }: { title: string; rows: readonly MoverRow[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-normal text-[var(--color-text-secondary)]">{title}</h3>
      {rows.length === 0 ? (
        <span className={MUTED}>— 前日比が出せる銘柄が無い</span>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => (
            <li key={row.ticker} className="flex min-w-0 items-baseline gap-2 border-b border-[var(--color-border-subtle)] py-1 text-[13px]">
              <Link href={`/stock/${encodeURIComponent(row.ticker)}`} prefetch={false} className="font-mono text-[12.5px] text-[var(--color-brand-700)] hover:underline">
                {row.ticker.replace(/\.T$/i, '')}
              </Link>
              <span className="min-w-0 flex-1 truncate text-[var(--color-text-primary)]">{row.name}</span>
              <span className={cn('tabular-nums', changeToneClass(row.changePercent))}>{formatChangePct(row.changePercent)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function MarketJpMovers() {
  const [state, setState] = useState<MoverState>({ status: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    const read = async (dir: 'asc' | 'desc') => {
      const response = await fetch(marketJpMoverUrl(dir), { signal: controller.signal })
      if (!response.ok) throw new Error(`screener ${response.status}`)
      return pickRows(await response.json())
    }
    Promise.all([read('desc'), read('asc')])
      .then(([up, down]) => setState({ status: 'ok', upDate: up.date, downDate: down.date, up: up.rows, down: down.rows }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        console.error('[market] JP movers read failed', error)
        setState({ status: 'failed' })
      })
    return () => controller.abort()
  }, [])

  if (state.status === 'loading') return <span className={MUTED}>読み込み中</span>
  if (state.status === 'failed') return <span className={MUTED}>— 値上がり率の一覧が読めなかった</span>
  return (
    <div className="flex flex-col gap-1">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <List title="値上がり率の上位" rows={state.up} />
        <List title="値下がり率の上位" rows={state.down} />
      </div>
      <span className={MUTED}>{marketJpMoverDateText(state.upDate, state.downDate)}</span>
    </div>
  )
}
