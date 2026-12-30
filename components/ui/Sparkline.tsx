// 小さな値動きの線（大引け概況の 24 営業日、表の 20日の値動き）。③ T4 で大引け概況の中から移した。
// 終わりが始まり以上なら上昇の赤、下なら下落の青（決まり design-rules 12/26。値は app/globals.css の --color-price-up・down）
export function Sparkline({
  values,
  label,
  className,
  width,
  height,
  emptyText = '—',
  emptyClassName,
}: {
  values: number[]
  label: string
  className?: string
  width?: number
  height?: number
  emptyText?: string
  emptyClassName?: string
}) {
  if (values.length < 2) return <span className={emptyClassName}>{emptyText}</span>
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1
  const points = values.map((value, index) => `${(index / (values.length - 1)) * 100},${32 - ((value - min) / span) * 28}`).join(' ')
  const up = values.at(-1)! >= values[0]
  return (
    <svg className={className} style={width && height ? { width, height } : undefined} viewBox="0 0 100 36" preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline points={points} fill="none" style={{ stroke: up ? 'var(--color-price-up, #c62828)' : 'var(--color-price-down, #1565c0)' }} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
