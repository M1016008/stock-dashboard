// 「今日」の米国株（U-T1、案 B）：日本株にあって米国株に無い 3 つを、更新の帯の下に 1 行でたたむ。
// 見本 design-20261230/us-01-today.html の foldedLine。サーバーで描く部品（状態を持たない）。
import Link from 'next/link'
import { usTodayFoldedItems } from '@/lib/today-us-fold'

export function TodayUsFoldedLine({
  savedTriggerCount,
  jpHref,
}: {
  /** 保存した米国株の条件トリガーの数（U-T2 の countUsSavedTriggers）。読めなかった時は null。 */
  savedTriggerCount: number | null
  /** 「日本株で見る」の行き先（呼ぶ側が area と下限を組む）。 */
  jpHref: string
}) {
  const items = usTodayFoldedItems(savedTriggerCount)
  return (
    <div
      role="note"
      aria-label="米国株に無いもの"
      className="flex flex-wrap items-center gap-x-[14px] gap-y-[2px] rounded-[8px] border border-[var(--color-border-subtle)] bg-white px-[10px] py-[6px] text-[12px] text-[var(--color-text-primary)] sm:gap-y-1 sm:px-[14px] sm:py-[7px]"
    >
      <b>米国株に無いもの</b>
      {items.map((item, index) => (
        <span key={item.label} className="contents">
          {index > 0 ? <span aria-hidden="true" className="hidden text-[var(--color-border-default)] sm:inline">｜</span> : null}
          <span title={item.why} className="sm:whitespace-nowrap">
            {item.label} <span className="ml-[2px] text-[var(--color-text-tertiary)]">{item.value}</span>
          </span>
        </span>
      ))}
      <Link href={jpHref} prefetch={false} className="ml-auto whitespace-nowrap text-[12px] text-[var(--color-brand-700)] hover:underline">
        日本株で見る →
      </Link>
    </div>
  )
}
