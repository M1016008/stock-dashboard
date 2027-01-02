'use client'
// ⑤ 構成銘柄の業種（見本 07c の 2 章、オーナー 1/3 朝の OK。四隅の名前はオーナーの言葉）。
// 横はその日までの 1 年の平均の強さ、縦は今日の強さ（日A のステージ 1 の割合 − 4 の割合、pt）。四隅の名前は横と縦の正負で決まり、ちょうど 0 の点はどの名前にも入れない。
// 選んだ業種だけ、1 か月前（20 営業日前）の点から今日の点へ矢印 1 本。名前は点・四隅の字・先に置いた名前をよけて置き、置けなければ出さない（表で読む）。
import { useState } from 'react'
import { useWidth } from '@/components/indices/nk225/Nk225Flow'
import type { SectorStrength } from '@/lib/nk225-page'
import { cn } from '@/lib/util/cn'

const THIN = 5 // 初めは 5 銘柄以上の業種だけ
const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const sgn = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(Math.round(value))}`
const dotColor = (x: number, y: number) => x === 0 || y === 0 ? 'var(--color-price-flat)' : y > 0 ? 'var(--color-price-up)' : 'var(--color-price-down)'
const CORNERS = [
  { name: '1 年も今も強い', rule: '1 年平均 ＋・今日 ＋', sx: 1, sy: 1 },
  { name: '1 年は弱め、今は強い', rule: '1 年平均 −・今日 ＋', sx: -1, sy: 1 },
  { name: '1 年は強め、今は弱い', rule: '1 年平均 ＋・今日 −', sx: 1, sy: -1 },
  { name: '1 年も今も弱い（上がりにくい）', rule: '1 年平均 −・今日 −', sx: -1, sy: -1 },
] as const
const textWidth = (text: string, size: number) => [...text].reduce((total, ch) => total + (/[ -~]/.test(ch) ? size * 0.57 : size), 0)

interface Point { group: string; n: number; x: number; y: number; x0: number | null; y0: number | null }
interface Box { x: number; y: number; w: number; h: number }

export function Nk225Sectors({ sectors, days }: { sectors: SectorStrength[]; days: number }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [all, setAll] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const points: Point[] = sectors.filter((item) => item.today != null && item.yearAvg != null).map((item) => ({
    group: item.group, n: item.members, x: item.yearAvg!, y: item.today!,
    x0: item.monthAgo?.yearAvg ?? null, y0: item.monthAgo?.strength ?? null,
  }))
  const big = points.filter((point) => point.n >= THIN)
  const shown = points.filter((point) => all || point.n >= THIN || point.group === selected)
  const pick = (group: string) => setSelected((current) => (current === group ? null : group))
  const yearWord = days < 250 ? `${days} 日` : '1 年'
  const narrow = width > 0 && width < 640
  const W = Math.max(width, 300)
  const H = narrow ? 400 : 440
  const pl = narrow ? 44 : 64, pr = 14, pt = narrow ? 36 : 14, pb = narrow ? 80 : 40 // 1440 は縦の軸の字を目盛りから離す（左 64）
  const sel = shown.find((point) => point.group === selected) ?? null
  const spread = Math.max(...shown.flatMap((point) => [Math.abs(point.x), sel === point && point.x0 != null ? Math.abs(point.x0) : 0]), 0)
  const xm = Math.max(30, Math.ceil((spread + 5) / 10) * 10)
  const X = (value: number) => pl + ((value + xm) / (2 * xm)) * (W - pl - pr)
  const Y = (value: number) => pt + ((100 - value) / 200) * (H - pt - pb)
  const xstep = narrow ? 25 : 10
  const xticks: number[] = []
  for (let v = -Math.floor(xm / xstep) * xstep; v <= xm; v += xstep) xticks.push(v)

  // 名前の置き場所（6 つから、点・四隅の字・先に置いた名前に重ならない所）
  const boxes: Box[] = shown.map((point) => ({ x: X(point.x) - 7, y: Y(point.y) - 7, w: 14, h: 14 }))
  if (!narrow) for (const c of CORNERS) {
    const w = Math.max(textWidth(c.name, 14), textWidth(c.rule, 10.5)) + 10
    boxes.push({ x: c.sx > 0 ? W - pr - 8 - w : pl + 8, y: c.sy > 0 ? pt + 2 : H - pb - 36, w, h: 30 })
  }
  if (sel?.x0 != null && sel.y0 != null) boxes.push({ x: X(sel.x0) - 5, y: Y(sel.y0) - 5, w: 10, h: 10 })
  const hit = (b: Box) => b.x < pl || b.x + b.w > W - pr || b.y < pt || b.y + b.h > H - pb
    || boxes.some((o) => b.x < o.x + o.w + 1 && b.x + b.w + 1 > o.x && b.y < o.y + o.h + 1 && b.y + b.h + 1 > o.y)
  const labels: { text: string; x: number; y: number; bold: boolean }[] = []
  const place = (text: string, cx: number, cy: number, force: boolean, bold: boolean) => {
    const w = textWidth(text, 11.5), h = 13
    const cand: [number, number][] = [[cx + 9, cy - 15], [cx + 9, cy + 2], [cx - 9 - w, cy - 15], [cx - 9 - w, cy + 2], [cx - w / 2, cy - 23], [cx - w / 2, cy + 10]]
    const found = cand.find(([x, y]) => !hit({ x, y, w, h }))
    // 選んだ業種の名前と「1 か月前」だけは、置けなくても出す（図の枠の中に収める）
    const spot: [number, number] | null = found ?? (force ? [Math.min(Math.max(cand[0][0], pl), W - pr - w), Math.min(Math.max(cand[0][1], pt), H - pb - h)] : null)
    if (!spot) return
    boxes.push({ x: spot[0], y: spot[1], w, h })
    labels.push({ text, x: spot[0], y: spot[1] + 11, bold })
  }
  if (width > 0) {
    if (sel) {
      place(`${sel.group}（${sel.n}）`, X(sel.x), Y(sel.y), true, true)
      if (sel.x0 != null && sel.y0 != null) place('1 か月前', X(sel.x0), Y(sel.y0), true, false)
    }
    for (const point of [...shown].sort((a, b) => b.n - a.n || a.group.localeCompare(b.group))) {
      if (point !== sel && point.n >= (narrow ? 10 : THIN)) place(point.group, X(point.x), Y(point.y), false, false)
    }
  }
  const zero = shown.filter((point) => point.x === 0 || point.y === 0).length
  const rows = [...points, ...sectors.filter((item) => item.today == null || item.yearAvg == null).map((item) => ({
    group: item.group, n: item.members, x: item.yearAvg, y: item.today, x0: item.monthAgo?.yearAvg ?? null, y0: item.monthAgo?.strength ?? null,
  }))].sort((a, b) => (b.y ?? -999) - (a.y ?? -999) || b.n - a.n || a.group.localeCompare(b.group))
  const order = [...shown].sort((a, b) => Number(a === sel) - Number(b === sel) || a.n - b.n)

  return (
    <div ref={ref}>
      <div className="mb-1 flex justify-end">
        <button type="button" onClick={() => setAll((value) => !value)} aria-pressed={all}
          className="min-h-[34px] rounded-md border border-[var(--color-border-default)] bg-[var(--color-surface-base)] px-3 text-[12px] text-[var(--color-text-secondary)] max-sm:min-h-10">
          {all ? `${THIN} 銘柄以上だけ（${big.length}）` : `全部出す（${points.length} 業種）`}
        </button>
      </div>
      {days < 250 && <p className="status-tag m-0 mb-1 !min-h-0 !py-0.5 !font-normal" data-tone="warning">平均は {days} 日ぶん（1 年に足りない）</p>}
      {narrow && <p className={cn(MUTED, 'm-0')}>縦：今日の強さ（ステージ 1 の割合 − 4 の割合）</p>}
      {width > 0 && (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className="block" role="img" aria-label="業種の強さの図。下の表と同じ数">
          <defs>
            <marker id="nk225-arrow" viewBox="0 0 10 10" refX="14" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0L10,5L0,10z" fill="var(--color-text-primary)" />
            </marker>
          </defs>
          {[-100, -50, 0, 50, 100].map((v) => (
            <g key={`y${v}`}>
              <line x1={pl} x2={W - pr} y1={Y(v)} y2={Y(v)} stroke={v === 0 ? 'var(--color-border-strong)' : 'var(--color-border-soft)'} />
              <text x={pl - 6} y={Y(v) + 4} fontSize={10.5} textAnchor="end" fill="var(--color-text-tertiary)">{sgn(v)}</text>
            </g>
          ))}
          {xticks.map((v) => (
            <g key={`x${v}`}>
              <line y1={pt} y2={H - pb} x1={X(v)} x2={X(v)} stroke={v === 0 ? 'var(--color-border-strong)' : 'var(--color-border-soft)'} strokeOpacity={v === 0 ? 1 : 0.6} />
              <text x={X(v)} y={H - pb + 14} fontSize={10.5} textAnchor="middle" fill="var(--color-text-tertiary)">{sgn(v)}</text>
            </g>
          ))}
          {CORNERS.map((c) => {
            // 390 は左の四隅の字を図の左の端から始める（下の左右の長い字どうしが重ならない）
            const x = narrow ? (c.sx > 0 ? W - 2 : 2) : (c.sx > 0 ? W - pr - 8 : pl + 8)
            const y = narrow ? (c.sy > 0 ? 13 : H - 28) : (c.sy > 0 ? pt + 16 : H - pb - 22)
            const anchor = c.sx > 0 ? 'end' : 'start'
            return (
              <g key={c.name}>
                <text x={x} y={y} fontSize={narrow ? 12 : 14} fontWeight={700} textAnchor={anchor} fill="var(--color-text-secondary)" paintOrder="stroke" stroke="var(--color-surface-base)" strokeWidth={4}>{c.name}</text>
                <text x={x} y={y + 14} fontSize={10.5} textAnchor={anchor} fill="var(--color-text-tertiary)" paintOrder="stroke" stroke="var(--color-surface-base)" strokeWidth={4}>{c.rule}</text>
              </g>
            )
          })}
          <text x={(W + pl) / 2} y={narrow ? H - pb + 30 : H - 4} fontSize={11.5} textAnchor="middle" fill="var(--color-text-secondary)">横：{yearWord}の平均の強さ（pt）</text>
          <text x={14} y={(H - pb + pt) / 2} fontSize={11.5} textAnchor="middle" fill="var(--color-text-secondary)" transform={`rotate(-90 14 ${(H - pb + pt) / 2})`}>
            {narrow ? '縦：今日の強さ（pt）' : '縦：今日の強さ（ステージ 1 の割合 − 4 の割合、pt）'}
          </text>
          {sel?.x0 != null && sel.y0 != null && (
            <g>
              <line x1={X(sel.x0)} y1={Y(sel.y0)} x2={X(sel.x)} y2={Y(sel.y)} stroke="var(--color-text-primary)" strokeWidth={2} markerEnd="url(#nk225-arrow)" />
              <circle cx={X(sel.x0)} cy={Y(sel.y0)} r={4} fill="var(--color-surface-base)" stroke="var(--color-text-primary)" strokeWidth={2} />
            </g>
          )}
          {order.map((point) => {
            const on = point === sel
            return (
              <circle key={point.group} cx={X(point.x)} cy={Y(point.y)} r={on ? 7 : narrow ? 5 : 6} fill={dotColor(point.x, point.y)}
                fillOpacity={on ? 1 : point.n < THIN ? 0.35 : 0.9} stroke={on ? 'var(--color-text-primary)' : 'var(--color-surface-base)'} strokeWidth={on ? 2.5 : 1}
                role="button" tabIndex={0} aria-pressed={on} aria-label={`${point.group}（${point.n} 銘柄）今日 ${sgn(point.y)}、平均 ${sgn(point.x)}`}
                className="cursor-pointer outline-none focus-visible:stroke-[var(--color-brand-700)] focus-visible:[stroke-width:3]" onClick={() => pick(point.group)}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(point.group) } }}>
                <title>{`${point.group}（${point.n} 銘柄）今日 ${sgn(point.y)}、平均 ${sgn(point.x)}`}</title>
              </circle>
            )
          })}
          {labels.map((label) => (
            <text key={`${label.text}-${label.x}`} x={label.x} y={label.y} fontSize={11.5} fontWeight={label.bold ? 700 : 400} fill="var(--color-text-primary)"
              paintOrder="stroke" stroke="var(--color-surface-base)" strokeWidth={3} pointerEvents="none">{label.text}</text>
          ))}
        </svg>
      )}
      {zero > 0 && <p className={cn(MUTED, 'm-0 mt-1')}>ちょうど 0 の点 {zero} つは、四隅のどの名前にも入れていない。</p>}
      <details className="mt-1">
        <summary className={cn(MUTED, 'cursor-pointer')}>業種の表（全 {rows.length} 業種。今日の強さの順）</summary>
        <div className="mt-1.5 max-h-[360px] overflow-y-auto rounded-md border border-[var(--color-border-soft)]">
          <table className="w-full border-collapse text-[12px] tabular-nums">
            <thead>
              <tr className="border-b border-[var(--color-border-default)] text-left text-[11px] text-[var(--color-text-tertiary)]">
                <th className="px-2 py-1 font-normal">業種</th><th className="text-right font-normal">銘柄</th><th className="text-right font-normal">今日</th>
                <th className="text-right font-normal">{yearWord}平均</th><th className="px-2 text-right font-normal">1 か月前</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.group} className={cn('border-b border-[var(--color-border-soft)]', row.group === selected && 'bg-[var(--color-surface-muted)]', row.n < THIN && 'text-[var(--color-text-tertiary)]')}>
                  <td className="px-1 py-0.5">
                    <button type="button" aria-pressed={row.group === selected} onClick={() => pick(row.group)} disabled={row.y == null || row.x == null}
                      className="rounded px-1.5 py-0.5 text-left hover:bg-[var(--color-surface-subtle)]">{row.group}</button>
                  </td>
                  <td className="text-right">{row.n}</td>
                  <td className={cn('text-right font-bold', row.y == null || row.y === 0 ? '' : row.y > 0 ? 'text-[var(--color-price-up-mid)]' : 'text-[var(--color-price-down-mid)]')}>{row.y == null ? '—' : sgn(row.y)}</td>
                  <td className="text-right">{row.x == null ? '—' : sgn(row.x)}</td>
                  <td className="px-2 text-right">{row.y0 == null ? '—' : sgn(row.y0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}
