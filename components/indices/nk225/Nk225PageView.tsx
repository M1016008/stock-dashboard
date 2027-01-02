'use client'
// 日経平均の詳しいページ（見本 07c、オーナー 1/3 の OK）。上から ① 今日の結論・② 誰が動かしたか・③ ステージのつながり・④ 多い 6 桁・⑤ 業種・⑥ 一覧。
// 長い説明は「？」の中。画面に残すのは暫定・数えていない銘柄・データの状態・権利の短い文だけ。
// 予想や売買のすすめは書かない。色は main の決まり（globals.css の変数）だけ。
import { useMemo, useState, type ReactNode } from 'react'
import { DataPopover } from '@/components/shared/DataPopover'
import { StageCode } from '@/components/ui/StageCode'
import { StageTag } from '@/components/ui/StageTag'
import { Nk225Flow } from '@/components/indices/nk225/Nk225Flow'
import { Nk225Sectors } from '@/components/indices/nk225/Nk225Sectors'
import { STAGE_LABELS } from '@/lib/hex-stage'
import {
  NK225_RULE, NK225_VIEWS, buildMovers, nk225Headline, nk225HeadlineInput, nk225ShareText, stageOf, filterLabel, matchesFilter, matchesPicks, togglePick, topCodes, topGroups, topPatterns,
  type Nk225FilterIndex, type Nk225Member, type Nk225Page, type Nk225View,
} from '@/lib/nk225-page'
import { cn } from '@/lib/util/cn'

// 帯の字が入るかどうか（24px ごとの幅。Tailwind が読めるように決まった名前で並べる）
const FITS = ['@min-[24px]:inline', '@min-[48px]:inline', '@min-[72px]:inline', '@min-[96px]:inline', '@min-[120px]:inline', '@min-[144px]:inline', '@min-[168px]:inline']
const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
// 区切りの番号（「今日」の箱の番号と同じ形）
const TodayNo = ({ n }: { n: number }) => (
  <span className="inline-flex size-[22px] shrink-0 items-center justify-center self-center rounded-full bg-[var(--color-brand-900)] text-[12px] font-bold text-white">{n}</span>
)
const CARD = 'rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-base)] p-3 sm:p-4'
const WEEK = ['日', '月', '火', '水', '木', '金', '土']
export const dayLabel = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（${WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`
const yen = (value: number, digits = 1) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value).toFixed(digits)}円`
const pct = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value).toFixed(2)}%`
const share = (value: number) => `${Math.round(value * 100)}%`
const signClass = (value: number | null) => value == null || value === 0 ? 'text-[var(--color-price-flat)]' : value > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'

function Help({ title, children }: { title: string; children: ReactNode }) {
  return (
    <DataPopover trigger={<span aria-hidden className="text-[12px] font-bold">?</span>} title={title} align="start" triggerAriaLabel={title} triggerTitle={title}
      triggerClassName="size-[22px] shrink-0 self-center justify-center rounded-full border border-[var(--color-border-default)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-200)]"
      showPatternBadge={false} className="w-[300px] max-w-[calc(100vw-24px)] sm:w-[420px]">
      <div className="space-y-1.5 text-[12.5px] leading-[1.65] text-[var(--color-text-secondary)]">{children}</div>
    </DataPopover>
  )
}

function Head({ n, title, note, help }: { n: number; title: string; note?: ReactNode; help?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <TodayNo n={n} />
      <h2 className="m-0 text-[16px] font-bold text-[var(--color-text-primary)]">{title}</h2>
      {note && <span className={MUTED}>{note}</span>}
      {help && <Help title={`${title}の見方`}>{help}</Help>}
    </div>
  )
}

/** 見る桁・絞り込みの切りかえ（見本 07c の形：枠の付いたボタン、選んだ物は紺の地） */
function Menu<T extends string | number>({ label, items, current, onChange }: { label: string; items: { key: T; label: string }[]; current: T; onChange: (key: T) => void }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className={cn(MUTED, 'mr-1')}>{label}</span>
      {items.map((item) => (
        <button key={String(item.key)} type="button" aria-pressed={item.key === current} onClick={() => onChange(item.key)}
          className={cn('min-h-[34px] rounded-md border px-2.5 text-[12px] transition-colors max-sm:min-h-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-brand-700)]',
            item.key === current ? 'border-[var(--color-brand-800)] bg-[var(--color-brand-800)] font-bold text-[var(--color-text-on-brand)]' : 'border-[var(--color-border-default)] bg-[var(--color-surface-base)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]')}>
          {item.label}
        </button>
      ))}
    </div>
  )
}

function Pending({ children }: { children: ReactNode }) {
  return <p className="m-0 rounded-md bg-[var(--color-surface-subtle)] px-3 py-2 text-[12px] text-[var(--color-text-secondary)]">{children}</p>
}

// ─── ② 誰が動かしたか ───
function Lead({ page }: { page: Nk225Page }) {
  const v = nk225HeadlineInput(page)
  const headline = nk225Headline(v)
  const parts: ReactNode[] = []
  if (!v.ready) {
    // 取り込みの前（や前日比が無い日）は、ステージの数だけ：日A でいちばん多いステージと、前の日からの差
    const counted = page.members.filter((member) => !member.excluded)
    const now = [0, 0, 0, 0, 0, 0, 0], before = [0, 0, 0, 0, 0, 0, 0]
    for (const member of counted) {
      now[stageOf(member.digits[0]) ?? 0] += 1
      if (member.previousDigits) before[stageOf(member.previousDigits[0]) ?? 0] += 1
    }
    let best = 1
    for (let stage = 2; stage <= 6; stage += 1) if (now[stage] > now[best]) best = stage
    const total = now.slice(1).reduce((a, b) => a + b, 0)
    const diff = now[best] - before[best]
    parts.push(<>日A はステージ {best}（{STAGE_LABELS[best]}）が <b className="tabular-nums">{now[best]}</b> 銘柄で最も多い（{total} のうち、前の日から {diff === 0 ? '±0' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)}`}）</>)
  } else {
    const counted = v.up + v.down
    const near = Math.abs(v.pct) < NK225_RULE.near
    const upSide = near ? v.up >= v.down : v.pct > 0
    parts.push(<>前日比 <b className={cn('tabular-nums', signClass(v.change))}>{yen(v.change, 2)}（{pct(v.pct)}）</b></>)
    parts.push(<>上げ <b className="tabular-nums text-[var(--color-price-up)]">{v.up}</b>・下げ <b className="tabular-nums text-[var(--color-price-down)]">{v.down}</b>・変わらず {v.flat}（{v.up + v.down + v.flat} 銘柄）</>)
    parts.push(<>{upSide ? '上げた' : '下げた'}銘柄 <b className="tabular-nums">{nk225ShareText(counted > 0 ? ((upSide ? v.up : v.down) / counted) * 100 : 50)}</b>（上げ＋下げ {counted} のうち）</>)
    parts.push(near
      ? <>上げの寄与 <b className="tabular-nums text-[var(--color-price-up)]">{yen(v.pos, 0)}</b> と下げの寄与 <b className="tabular-nums text-[var(--color-price-down)]">{yen(v.neg, 0)}</b></>
      : <>上位 5 銘柄が{v.pct > 0 ? '上げ' : '下げ'}の寄与の <b className="tabular-nums">{nk225ShareText(v.top5)}</b></>)
  }
  return (
    <section className={CARD} aria-label="今日の結論">
      <Head n={1} title="今日の結論" help={<>
        <p className="m-0"><b>見出しの決め方</b>（上から順に見て、最初に当てはまった 1 つ）</p>
        <ol className="m-0 list-decimal pl-5">
          <li>取り込みの前・前日比が無い日 →「日経平均の値は準備中」</li>
          <li>前日比の率の大きさが {NK225_RULE.near}% 未満（横ばい）は金額で分ける：小さい側の寄与が上げ＋下げの寄与の {NK225_RULE.offset}% 以上 →「上げと下げが打ち消し合った日」、ほか →「指数の動きが小さかった日」</li>
          <li>上げの日（下げの日も同じ境目）：上げた銘柄が {NK225_RULE.minority}% 未満 → 上位 5 銘柄が {NK225_RULE.top5}% 以上 → 上げた銘柄が {NK225_RULE.broad}% 以上 → それ以外（「半分ほどの銘柄が…」）</li>
        </ol>
        <p className="m-0">銘柄の割合は「上げ＋下げ」の銘柄数で割る（変わらずと、寄与を出せない銘柄は入れない）。金額は上げ＋下げの寄与の大きさの和で割る。上位 5 銘柄の割合は、その向きの寄与の合計で割る。比べるのは丸める前の値。前日比は日経平均の終値の前日比。</p>
      </>} />
      <p className="m-0 text-[19px] font-bold leading-[1.4] text-[var(--color-text-primary)] sm:text-[24px]">{headline.text}</p>
      <p className="m-0 mt-1 text-[12.5px] leading-[1.8] text-[var(--color-text-secondary)]">
        {parts.map((part, index) => <span key={index}>{index > 0 && <span aria-hidden className="mx-1.5 text-[var(--color-text-tertiary)]">｜</span>}{part}</span>)}
      </p>
    </section>
  )
}

function Sectors({ page }: { page: Nk225Page }) {
  return (
    <section className={CARD} aria-label="構成銘柄の業種">
      <Head n={5} title="構成銘柄の業種" help={<>
        <p className="m-0">強さ ＝ 日A がステージ 1 の銘柄の割合 − ステージ 4 の割合（pt）。縦は今日、横はその日までの 1 年の平均。</p>
        <p className="m-0">四隅の名前は、横と縦の正負で決まる。ちょうど 0 の点（横か縦が 0）はどの名前にも入れない。</p>
        <p className="m-0">初めは 5 銘柄以上の業種だけ。「全部出す」で残りも薄い点で出す。点か表の行を押すと、その業種の 1 か月前（20 営業日前）の点から今日の点へ矢印を引く。</p>
        <p className="m-0">今の構成銘柄・今の業種（60 分類）で計算している。1〜2 銘柄の業種は強さが −100・−50・0・+50・+100 に寄る。</p>
      </>} />
      <Nk225Sectors sectors={page.sectors} days={page.sectorDays} />
    </section>
  )
}

function Movers({ page }: { page: Nk225Page }) {
  const movers = page.breakdownReady ? buildMovers(page.members) : null
  const lagging = page.sources.breakdownAsOf && page.date && page.sources.breakdownAsOf < page.date ? page.sources.breakdownAsOf : null
  if (!movers) {
    return (
      <section className={CARD}>
        <Head n={2} title="誰が動かしたか" />
        <Pending>{lagging
          ? `準備中（この日の寄与はまだ取り込んでいません。取り込んだのは ${dayLabel(lagging)} まで）。`
          : page.breakdownReady
            ? '寄与を出せる銘柄がありません（株価が無いなど）。'
            : '準備中（日経平均の終値・前日比、寄与、値上がり・値下がりの数は、取り込みの後に出ます）。'}</Pending>
        {page.cautions.map((text) => <p key={text} className="status-tag mt-2 !min-h-0 !whitespace-normal !py-1 !font-normal" data-tone="warning">{text}</p>)}
      </section>
    )
  }
  const moved = movers.upSide.sum - movers.downSide.sum
  const seg = (value: number, total: number, tone: string, text: string) => value > 0 && (
    <span className={cn('@container flex h-full items-center justify-center overflow-hidden whitespace-nowrap text-[11px] font-bold text-white', tone)} style={{ width: `${(value / total) * 100}%` }}>
      {/* 字は入る幅のときだけ（同じ数は帯の下に書いてある） */}
      <span className={cn('hidden', FITS[Math.min(FITS.length - 1, Math.ceil((text.length * 7 + 8) / 24) - 1)])}>{text}</span>
    </span>
  )
  const side = (title: string, data: typeof movers.upSide, tone: string) => {
    const max = Math.max(...data.top.map((item) => Math.abs(item.points)), 1)
    return (
      <div className="min-w-0">
        <h3 className={cn('m-0 mb-1 text-[12px] font-bold', signClass(data.sum))}>{title} 上位 {data.top.length}</h3>
        <ul className="m-0 list-none p-0">
          {data.top.map((item) => (
            <li key={item.ticker} className="grid grid-cols-[minmax(0,1fr)_minmax(40px,30%)_64px] items-center gap-2 border-b border-[var(--color-border-soft)] py-1 text-[12.5px] sm:grid-cols-[minmax(0,1fr)_minmax(60px,34%)_64px_36px]">
              <span className="truncate"><span className="tabular-nums text-[var(--color-text-tertiary)]">{item.ticker}</span> {item.name} <span className={MUTED}>{item.group}</span></span>
              <span className="h-3 rounded-sm bg-[var(--color-surface-muted)]"><span className={cn('block h-full rounded-sm', tone)} style={{ width: `${(Math.abs(item.points) / max) * 100}%` }} /></span>
              <span className={cn('text-right font-bold tabular-nums', signClass(item.points))}>{yen(item.points)}</span>
              <span className={cn(MUTED, 'hidden text-right tabular-nums sm:inline')}>{share(item.share)}</span>
            </li>
          ))}
        </ul>
      </div>
    )
  }
  return (
    <section className={CARD}>
      <Head n={2} title="誰が動かしたか"
        help={<><p>上の帯は銘柄の数、下の帯は動かした金額（円）です。</p><p>銘柄の数は {movers.total} 銘柄で割ります（流れの図は数えない銘柄を除いた数）。</p><p>動かした金額は、上げの寄与と下げの寄与の大きさを別々に足し、その和で割ります。2 つの割合の和は 100% です。上位 5 の右の % は、その向きの寄与の合計に占める割合です。</p><p>寄与はこのサイトの計算です。</p></>} />
      <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
        <p className="m-0 text-[12px] font-bold">銘柄の数<span className={cn(MUTED, 'block font-normal')}>{movers.total} 銘柄で割る</span></p>
        <div>
          <div className="flex h-[34px] overflow-hidden rounded-[5px]" role="img" aria-label={`上げ ${movers.up}、変わらず ${movers.flat}、下げ ${movers.down}`}>
            {seg(movers.up, movers.total, 'bg-[var(--color-price-up)]', String(movers.up))}
            {seg(movers.flat, movers.total, 'bg-[var(--color-border-strong)]', '')}
            {seg(movers.unpriced, movers.total, 'bg-[var(--color-surface-muted)]', '')}
            {seg(movers.down, movers.total, 'bg-[var(--color-price-down)]', String(movers.down))}
          </div>
          <p className={cn(MUTED, 'mt-0.5')}>
            <span className="text-[var(--color-price-up)]">上げ {movers.up}</span>　変わらず {movers.flat}　<span className="text-[var(--color-price-down)]">下げ {movers.down}</span>{movers.unpriced > 0 && `　寄与を出せない ${movers.unpriced}（株価が無いなど）`}　合計 {movers.total}
          </p>
        </div>
        <p className="m-0 text-[12px] font-bold">動かした金額<span className={cn(MUTED, 'block font-normal')}>上げ＋下げ {Math.round(moved)}円 で割る</span></p>
        <div>
          <div className="flex h-[34px] overflow-hidden rounded-[5px]" role="img" aria-label={`上げの寄与 ${yen(movers.upSide.sum)}、下げの寄与 ${yen(movers.downSide.sum)}`}>
            {seg(movers.upSide.sum, moved, 'bg-[var(--color-price-up)]', `${yen(movers.upSide.sum, 0)}（${share(movers.upSide.sum / moved)}）`)}
            {seg(-movers.downSide.sum, moved, 'bg-[var(--color-price-down)]', `${yen(movers.downSide.sum, 0)}（${share(-movers.downSide.sum / moved)}）`)}
          </div>
          <p className={cn(MUTED, 'mt-0.5')}>
            <span className="text-[var(--color-price-up)]">上げの寄与 {yen(movers.upSide.sum)}（{share(movers.upSide.sum / (moved || 1))}）</span>
            <span className="text-[var(--color-price-down)]">下げの寄与 {yen(movers.downSide.sum)}（{share(-movers.downSide.sum / (moved || 1))}）</span>
            <span className="block">差し引き {yen(movers.net, 2)}（このサイトの計算）</span>
          </p>
        </div>
      </div>
      {page.cautions.map((text) => <p key={text} className="status-tag mt-2 !min-h-0 !whitespace-normal !py-1 !font-normal" data-tone="warning">{text}</p>)}
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        {side('上げた銘柄', movers.upSide, 'bg-[var(--color-price-up)]')}
        {side('下げた銘柄', movers.downSide, 'bg-[var(--color-price-down)]')}
      </div>
    </section>
  )
}

// ─── ③ ステージのつながり ───
function StageFlow({ page, view, setView, filter, setFilter, picks, setPicks }: {
  page: Nk225Page; view: Nk225View; setView: (view: Nk225View) => void; filter: Nk225FilterIndex; setFilter: (filter: Nk225FilterIndex) => void
  picks: Map<number, number>; setPicks: (picks: Map<number, number>) => void
}) {
  const digits = NK225_VIEWS[view].digits
  const isLit = (member: Nk225Member) => matchesFilter(member, filter, view) && matchesPicks(member, picks)
  const counted = page.members.filter((member) => !member.excluded)
  const excluded = page.members.length - counted.length
  const active = filter !== 0 || picks.size > 0
  const litCount = counted.filter(isLit).length
  const patterns = topPatterns(counted.filter(isLit), digits, 5)
  const groups = topGroups(page.members, isLit, 5)
  const pickText = [...picks].sort((a, b) => a[0] - b[0]).map(([digit, stage]) => `${['日A', '日B', '週A', '週B', '月A', '月B'][digit]} ${stage === 0 ? 'データなし' : stage}`).join(' かつ ')
  return (
    <section className={CARD}>
      <Head n={3} title="構成銘柄のステージのつながり" note={page.date ? `${dayLabel(page.date)} の 1 日ぶん` : undefined}
        help={<>
          <p>時間の流れの図ではありません。同じ日の 1 銘柄の桁を、左の桁から右の桁へ 1 本の帯でつないで束ねた図です。</p>
          <p>帯の太さは銘柄の数、帯の色は左の柱のステージです。どの列も上から 1・2・3・4・5・6 の順です。</p>
          <p>柱を押すと、その銘柄だけに色が付きます。別の列の柱も続けて押すと「かつ」で絞ります。同じ列の別の柱を押すと選び直し、もう一度押すと外れます。</p>
          <p>桁が無い銘柄は、その列のいちばん下の「データなし」（斜線）に入ります。柱の合計はどの列も {counted.length} 銘柄です。</p>
          <p>ステージは 1→2→3→4→5→6 と回り、6 の次は 1 へ戻ります。週・月の桁は、週・月が終わるまで変わりうるので「暫定」です。</p>
        </>} />
      <Menu label="見る桁" current={view} onChange={(key) => { setView(key); setPicks(new Map()) }}
        items={(Object.keys(NK225_VIEWS) as Nk225View[]).map((key) => ({ key, label: NK225_VIEWS[key].label }))} />
      <Menu label="絞り込み" current={filter} onChange={setFilter}
        items={([0, 1, 2, 3, 4] as Nk225FilterIndex[]).map((key) => ({ key, label: filterLabel(key, view) }))} />
      <div className="my-2 flex flex-wrap gap-x-3 gap-y-1" aria-label="ステージの色">
        {[1, 2, 3, 4, 5, 6].map((stage) => (
          <span key={stage} className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-secondary)]"><StageTag stage={stage} size="xs" />{STAGE_LABELS[stage]}</span>
        ))}
      </div>
      <p className={cn(MUTED, 'mb-2')}>選んでいる柱　{pickText || 'なし'}</p>
      <Nk225Flow members={page.members} digits={digits} isLit={isLit} active={active} picks={picks}
        onPick={(digit, slot) => setPicks(togglePick(picks, digit, slot === 6 ? 0 : slot + 1))} />
      {excluded > 0 && <p className={cn(MUTED, 'mt-1')}>ほかに {excluded} 銘柄は数えていません（過去の株式分割の補正が済んでいないなど）。</p>}
      <div className="mt-3 grid gap-4 md:grid-cols-[160px_minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <h3 className="m-0 text-[12px] font-bold">色が付いている銘柄</h3>
          <p className="m-0 text-[22px] font-bold tabular-nums">{litCount}<span className={cn(MUTED, 'ml-1')}>/ {counted.length} 銘柄</span></p>
        </div>
        <div>
          <h3 className="m-0 mb-1 text-[12px] font-bold">多い桁の並び（{digits.map((digit) => ['日A', '日B', '週A', '週B', '月A', '月B'][digit]).join('・')}）</h3>
          <ul className="m-0 list-none p-0">
            {patterns.map((item) => (
              <li key={item.key} className="flex items-center justify-between border-b border-[var(--color-border-soft)] py-1 text-[12px]">
                <span className="inline-flex gap-0.5">{[...item.key].map((stage, i) => <StageTag key={i} stage={Number(stage)} size="xs" />)}</span>
                <span className="tabular-nums">{item.count} 銘柄</span>
              </li>
            ))}
            {patterns.length === 0 && <li className={MUTED}>色が付いている銘柄はありません</li>}
          </ul>
        </div>
        <div>
          <h3 className="m-0 mb-1 text-[12px] font-bold">多い業種</h3>
          <ul className="m-0 list-none p-0">
            {groups.map((item) => (
              <li key={item.group} className="flex items-center justify-between gap-2 border-b border-[var(--color-border-soft)] py-1 text-[12px]">
                <span className="truncate">{item.group} <span className={MUTED}>業種の {item.size} 銘柄のうち</span></span>
                <span className="shrink-0 tabular-nums">{item.count} 銘柄</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

// ─── ④ 多い 6 桁 ───
function TopCodes({ page }: { page: Nk225Page }) {
  const result = topCodes(page.members, 10)
  const max = Math.max(1, ...result.codes.map((item) => Math.max(item.count, item.previous ?? 0)))
  const excluded = page.members.filter((member) => member.excluded).length
  return (
    <section className={CARD}>
      <Head n={4} title="多い 6 桁" help={<>
        <p>棒は今日の銘柄数、点線は前の日{page.previousDate ? `（${dayLabel(page.previousDate)}）` : ''}の数の位置です。</p>
        <p>6 桁は 日A・日B｜週A・週B｜月A・月B の順です。6 桁がそろう {result.counted} 銘柄で数えました。</p>
      </>} />
      <ol className="m-0 list-none p-0">
        {result.codes.map((item, index) => (
          <li key={item.key} className="grid grid-cols-[18px_auto_minmax(0,1fr)] items-center gap-2 py-1 text-[12px] sm:grid-cols-[18px_auto_minmax(0,1fr)_150px]">
            <span className={cn(MUTED, 'tabular-nums')}>{index + 1}</span>
            <StageCode stages={item.key} size="xs" />
            <span className="relative h-4 rounded-sm bg-[var(--color-surface-muted)]">
              <span className="block h-full rounded-sm bg-[var(--color-text-secondary)]" style={{ width: `${(item.count / max) * 100}%` }} />
              {item.previous != null && <span aria-hidden className="absolute -top-0.5 h-5 border-l-2 border-dashed border-[var(--color-text-primary)] shadow-[1px_0_0_var(--color-surface-base),-1px_0_0_var(--color-surface-base)]" style={{ left: `${(item.previous / max) * 100}%` }} />}
            </span>
            <span className="col-span-3 text-right tabular-nums sm:col-span-1">
              <b>{item.count}</b> 銘柄 <span className={MUTED}>{item.previous == null ? '前の日なし' : `前の日 ${item.previous}（${item.count - item.previous > 0 ? '+' : item.count === item.previous ? '±' : '−'}${Math.abs(item.count - item.previous)}）`}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className={cn(MUTED, 'mt-1')}>
        {result.skipped > 0 && `桁が無い ${result.skipped} 銘柄は数えていません。`}{excluded > 0 && `ほかに ${excluded} 銘柄は数えていません（過去の株式分割の補正が済んでいないなど）。`}
      </p>
    </section>
  )
}

// ─── ⑥ 銘柄の一覧 ───
function List({ page, lit, active }: { page: Nk225Page; lit: (member: Nk225Member) => boolean; active: boolean }) {
  const rows = useMemo(() => {
    const list = active ? page.members.filter((member) => !member.excluded && lit(member)) : [...page.members]
    return page.breakdownReady
      ? list.sort((a, b) => (b.points ?? -Infinity) - (a.points ?? -Infinity) || a.ticker.localeCompare(b.ticker))
      : list.sort((a, b) => Math.abs(b.returnPct ?? -1) - Math.abs(a.returnPct ?? -1) || a.ticker.localeCompare(b.ticker))
  }, [page, lit, active])
  return (
    <details className={cn(CARD, 'group')}>
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2 text-[15px] font-bold [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="inline-block w-3 text-[11px] text-[var(--color-text-tertiary)] transition-transform group-open:rotate-90">▶</span>
        <TodayNo n={6} /> 銘柄の一覧
        <span className={MUTED}>{rows.length} 銘柄・{page.breakdownReady ? '寄与の大きい順' : '前日比の大きさの順'}{active ? '・流れの図で選んだ銘柄' : ''}・押すと開く</span>
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-[12px] sm:min-w-[560px]">
          <thead>
            <tr className="border-b border-[var(--color-border-default)] text-left text-[11px] text-[var(--color-text-tertiary)]">
              <th className="py-1 font-normal">コード・名前</th><th className="hidden font-normal sm:table-cell">業種</th>
              <th className="text-right font-normal">寄与</th><th className="text-right font-normal">前日比</th><th className="hidden pl-3 font-normal sm:table-cell">6 桁</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((member) => (
              <tr key={member.ticker} className="border-b border-[var(--color-border-soft)]">
                <td className="py-1"><a href={`/stock/${member.ticker}`} className="text-[var(--color-brand-700)] hover:underline"><span className="tabular-nums">{member.ticker}</span> {member.name}</a>
                  {member.excluded && <span className={cn(MUTED, 'ml-1')}>数えない</span>}
                  {/* 390 では業種と 6 桁をこの下の段に置き、寄与・前日比が切れずに入るようにする */}
                  <span className="mt-0.5 flex items-center gap-1.5 sm:hidden"><StageCode stages={member.digits} size="xs" /><span className={MUTED}>{member.group}</span></span></td>
                <td className="hidden sm:table-cell">{member.group}</td>
                <td className={cn('whitespace-nowrap pl-2 text-right tabular-nums', signClass(member.points))}>{member.points == null ? (page.breakdownReady ? '—' : '準備中') : yen(member.points)}</td>
                <td className={cn('whitespace-nowrap pl-2 text-right tabular-nums', signClass(member.returnPct))}>{member.returnPct == null ? '—' : pct(member.returnPct)}</td>
                <td className="hidden pl-3 sm:table-cell"><StageCode stages={member.digits} size="xs" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export function Nk225PageView({ page }: { page: Nk225Page }) {
  const [view, setView] = useState<Nk225View>('all')
  const [filter, setFilter] = useState<Nk225FilterIndex>(0)
  const [picks, setPicks] = useState<Map<number, number>>(new Map())
  const lit = useMemo(() => (member: Nk225Member) => matchesFilter(member, filter, view) && matchesPicks(member, picks), [filter, view, picks])
  const notice = `${page.notice.rights}${page.notice.disclaimer}観測した事実で、予想や売買のすすめではありません。`
  return (
    <div className="mx-auto flex max-w-[1328px] flex-col gap-3 px-3 py-3 sm:gap-3.5 sm:px-6">
      <nav aria-label="パンくず" className={MUTED}>マーケット › 日経平均</nav>
      <header>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="m-0 text-[20px] font-bold">日経平均</h1>
          {page.index ? (
            <>
              <span className="text-[22px] font-bold tabular-nums">{page.index.close.toLocaleString('ja-JP', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              <span className={cn('text-[13px] font-bold tabular-nums', signClass(page.index.change))}>{yen(page.index.change, 2)}（{pct(page.index.changePct)}）</span>
            </>
          ) : <span className="text-[13px] text-[var(--color-text-secondary)]">終値・前日比は準備中</span>}
          {page.date && <span className={MUTED}>{dayLabel(page.date)} の値{page.breakdownReady ? '' : '（ステージと株価だけ）'}</span>}
        </div>
        <p className={cn(MUTED, 'mt-1')}>{notice}</p>
      </header>
      {page.status === 'no_data' ? <Pending>この日のステージがまだありません。</Pending> : (
        <>
          <Lead page={page} />
          <Movers page={page} />
          <StageFlow page={page} view={view} setView={setView} filter={filter} setFilter={setFilter} picks={picks} setPicks={setPicks} />
          <TopCodes page={page} />
          <Sectors page={page} />
          <List page={page} lit={lit} active={filter !== 0 || picks.size > 0} />
        </>
      )}
      <p className={MUTED}>{notice}構成銘柄・業種は今の一覧で数えています。</p>
    </div>
  )
}
