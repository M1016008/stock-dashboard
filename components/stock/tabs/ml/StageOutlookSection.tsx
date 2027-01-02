'use client'

// 次の 6 ステージの見通し（見本 03 の案 A＋上に 10日後・20日後の帯。12/30 オーナー決定）。ML予測のタブの一番上。
// 今の 6 桁のコードを 1 つのまとまりとして、過去の同じコードの場面が N 日後に上がった・下がった割合と、
// 上がった場面・下がった場面それぞれの行き先のコードを出す。表は /api/stage-outlook を読むだけ（計算はしない）。

import { useEffect, useState } from 'react'
import { StageDigits } from '@/components/stock/StockChartStagePanels'
import { StageOutlookDistribution } from '@/components/stock/tabs/ml/StageOutlookDistribution'
import { STAGE_OUTLOOK_END, STAGE_OUTLOOK_START, STAGE_OUTLOOK_V2_DEFINITION } from '@/lib/stage-outlook'
import {
  buildStageOutlookBaseline,
  buildStageOutlookHorizon,
  STAGE_OUTLOOK_MIN_SCENES,
  STAGE_OUTLOOK_MIN_TICKERS,
  type StageOutlookBaselineView,
  type StageOutlookHorizonView,
  type StageOutlookResponse,
  type StageOutlookSideView,
} from '@/lib/stage-outlook-view'

// 棒と帯の色は ML の確率と同じ薄い赤・薄い青（見本 03。株価の上がり下がりの濃い赤・青にしない）
const BAR = { up: '#d9898a', down: '#7fa7d6' } as const
const INK = { up: 'var(--color-price-up-mid)', down: 'var(--color-price-down-mid)' } as const
const SIDE_LABEL = { up: '上がった', down: '下がった' } as const
const HORIZONS = [10, 20] as const
type Horizon = (typeof HORIZONS)[number]

const count = (value: number) => value.toLocaleString('ja-JP')
const percent = (value: number | null) => (value == null ? '—' : `${Math.round(value * 100)}%`)
const period = `${STAGE_OUTLOOK_START.slice(0, 7)}〜${STAGE_OUTLOOK_END.slice(0, 7)}`

type Read = { code: string; data: StageOutlookResponse | null; failed: boolean }

export function StageOutlookSection({ code, asOf, analysisDate = null }: { code: string | null; asOf: string | null; analysisDate?: string | null }) {
  // 数えた期間（〜2022-12）より前の日を指定した画面では、その日より後の値動きが混ざるので出さない
  const beforeEnd = analysisDate != null && analysisDate <= STAGE_OUTLOOK_END
  const [read, setRead] = useState<Read | null>(null)
  // 下の図（騰落率の山）と表は最初に 20日後。10日後は山の見出しの右の切り替えで出す（上の 2 つの帯はいつも出す）
  const [tableHorizon, setTableHorizon] = useState<Horizon>(20)

  useEffect(() => {
    if (!code || code.includes('-') || beforeEnd) return
    let cancelled = false
    fetch(`/api/stage-outlook?code=${encodeURIComponent(code)}`, { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((data: StageOutlookResponse) => { if (!cancelled) setRead({ code, data, failed: false }) })
      .catch(() => { if (!cancelled) setRead({ code, data: null, failed: true }) })
    return () => { cancelled = true }
  }, [code, beforeEnd])

  const current = read && read.code === code ? read : null
  const ready = current?.data?.status === 'ready' ? current.data : null
  const horizons: Record<Horizon, StageOutlookHorizonView | null> | null = ready
    ? { 10: buildStageOutlookHorizon(ready.summary, ready.next, 10), 20: buildStageOutlookHorizon(ready.summary, ready.next, 20) }
    : null
  // 売買代金の絞りは v2 だけ（v1 には絞りが無い）。文は表の版から決める
  const turnoverFiltered = ready?.definition === STAGE_OUTLOOK_V2_DEFINITION

  let body: React.ReactNode
  if (!code) body = <Message>今の 6 桁のコードを読み込み中…</Message>
  else if (beforeEnd) body = <Message>{STAGE_OUTLOOK_END} 以前の日の画面では出しません（数えた場面にこの日より後の値動きが入るため）。</Message>
  else if (code.includes('-')) body = <Message>今のコードに決まらない桁（-）があるので、見通しは出せません（決まらない桁がある日は場面に数えていません）。</Message>
  else if (!current) body = <Message>過去の同じ 6 桁の場面を読み込み中…</Message>
  else if (current.failed || !current.data) body = <Message>見通しを読み込めませんでした。</Message>
  else if (current.data.status === 'not_ready') body = <Message>見通しの表がまだありません（表を作った後に出ます）。</Message>
  else if (current.data.status === 'undetermined') body = <Message>今のコードに決まらない桁（-）があるので、見通しは出せません。</Message>
  else if (!horizons || (!horizons[10] && !horizons[20])) body = <Message>この期間に同じ 6 桁のコードの場面はありません。</Message>
  else body = (
    <>
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
        {HORIZONS.map((h) => (
          <HorizonBand key={h} horizon={h} view={horizons[h]} isTable={h === tableHorizon} baseline={buildStageOutlookBaseline(ready?.baseline ?? [], horizons[h], h)} />
        ))}
      </div>
      <StageOutlookDistribution
        horizon={tableHorizon}
        pending={!ready?.distribution}
        row={ready?.distribution?.find((row) => row.horizonDays === tableHorizon) ?? null}
        nFlat={horizons[tableHorizon]?.nFlat ?? 0}
        toggle={<HorizonToggle horizon={tableHorizon} onHorizon={setTableHorizon} />}
      />
      <NextCodeTables code={code} view={horizons[tableHorizon]} horizon={tableHorizon} />
      <Notes view={horizons[tableHorizon]} horizon={tableHorizon} turnoverFiltered={turnoverFiltered} distribution={Boolean(ready?.distribution)} />
    </>
  )

  return (
    <section aria-labelledby="stage-outlook-title" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-[var(--color-border-soft)] bg-white p-3.5">
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 id="stage-outlook-title" className="m-0 text-[14px] font-bold text-[var(--color-text-primary)]">次の 6 ステージの見通し</h3>
        <Pill>参考・精度検証中</Pill>
        <Pill>探索</Pill>
        <span className="text-[11px] text-[var(--color-text-tertiary)] md:ml-auto">過去の同じ 6 桁の場面から（日本株・{period}{turnoverFiltered && '・売買代金 1 億円以上'}）</span>
      </header>
      {code && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-text-tertiary)]">
          <span>今のコード</span>
          <StageDigits code={code} />
          {asOf && <span>{asOf} の値</span>}
        </div>
      )}
      {body}
    </section>
  )
}

function Message({ children }: { children: React.ReactNode }) {
  return <p className="m-0 text-[12.5px] text-[var(--color-text-secondary)]">{children}</p>
}

function Pill({ children }: { children: React.ReactNode }) {
  return <span className="rounded-[4px] bg-[var(--color-surface-muted)] px-1.5 text-[11px] text-[var(--color-text-secondary)]">{children}</span>
}

/** 上の帯：その期間に上がった｜下がった割合（変わらずは入れない）。データ不足の側は薄くして理由 */
function HorizonBand({ horizon, view, isTable, baseline }: { horizon: Horizon; view: StageOutlookHorizonView | null; isTable: boolean; baseline: StageOutlookBaselineView | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-1" data-stage-outlook-band={horizon}>
      <div className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-[var(--color-text-tertiary)]">
        <span className="text-[14px] font-bold text-[var(--color-text-primary)]">{horizon}日後</span>
        {isTable && <span className="font-semibold text-[var(--color-text-secondary)]">下の図と表</span>}
        {view && <span>同じ 6 桁の場面 <b className="num text-[var(--color-text-primary)]">{count(view.nScenes)}</b> 件・場面のある日 {count(view.nDates)} 日</span>}
      </div>
      {!view || view.nScenes === 0 ? (
        <Message>この期間の場面はありません。</Message>
      ) : view.nScenes - view.nFlat === 0 ? (
        <Message>場面はすべて変わらずなので、割合は出せません。</Message>
      ) : (
        <>
          <div className="flex h-3 overflow-hidden rounded-[3px] bg-[var(--color-surface-muted)]" role="img" aria-label={`${horizon}日後 上がった ${percent(view.up.share)}・下がった ${percent(view.down.share)}`}>
            {(['up', 'down'] as const).map((side) => (
              <span key={side} style={{ width: `${(view[side].share ?? 0) * 100}%`, background: BAR[side], opacity: view[side].shortage ? 0.35 : 1 }} />
            ))}
          </div>
          <div className="flex justify-between gap-3">
            {(['up', 'down'] as const).map((side) => <BandSide key={side} side={view[side]} />)}
          </div>
        </>
      )}
      {baseline && <BaselineLine baseline={baseline} />}
    </div>
  )
}

/** 比べる基準の 1 行。差は観測として書く（売買を勧める言葉にしない）。データ不足の側がある帯は平均だけ */
function BaselineLine({ baseline }: { baseline: StageOutlookBaselineView }) {
  const diff = baseline.diffPt == null ? null : baseline.diffPt === 0 ? '±0pt' : `${baseline.diffPt > 0 ? '+' : '−'}${Math.abs(baseline.diffPt)}pt`
  return (
    <p className="m-0 text-[11px] text-[var(--color-text-tertiary)]" data-stage-outlook-baseline>
      全部のコードの平均：上がった <span className="num">{percent(baseline.upShare)}</span>・下がった <span className="num">{percent(baseline.downShare)}</span>
      {diff && <>（このコードの上がった割合は平均と <span className="num">{diff}</span>）</>}
    </p>
  )
}

function BandSide({ side }: { side: StageOutlookSideView }) {
  return (
    <div className={`flex flex-col text-[11px] text-[var(--color-text-tertiary)] ${side.direction === 'down' ? 'items-end text-right' : ''}`}>
      <span className="text-[12.5px] font-bold" style={{ color: INK[side.direction] }}>{SIDE_LABEL[side.direction]} <span className="num">{percent(side.share)}</span></span>
      <span className="num">{count(side.n)} 件（{count(side.nTickers)} 銘柄）</span>
      {side.shortage && <span className="font-semibold text-[#92400e]">データ不足：{side.shortage}</span>}
    </div>
  )
}

/** 山の見出しの右の切り替え（1 つ）。山と下の表の両方を切り替える */
function HorizonToggle({ horizon, onHorizon }: { horizon: Horizon; onHorizon: (h: Horizon) => void }) {
  return (
        <div role="group" aria-label="下の図と表の期間" className="ml-auto inline-flex items-center gap-1">
          <span className="text-[11px] text-[var(--color-text-tertiary)]">下の図と表</span>
          {([20, 10] as const).map((h) => (
            <button
              key={h}
              type="button"
              aria-pressed={h === horizon}
              onClick={() => onHorizon(h)}
              className={`h-7 rounded-[5px] border px-2.5 text-[12px] ${h === horizon ? 'border-[var(--color-brand-700)] bg-[var(--color-brand-700)] text-white' : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)]'}`}
            >
              {h}日後
            </button>
          ))}
        </div>
  )
}

/** 下の表：上がった場面と下がった場面に分けて、行き先のコードの多い順に 8 つ＋その他 */
function NextCodeTables({ code, view, horizon }: { code: string; view: StageOutlookHorizonView | null; horizon: Horizon }) {
  return (
    <div className="flex flex-col gap-2 border-t border-[var(--color-border-soft)] pt-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="m-0 text-[13px] font-bold text-[var(--color-text-primary)]">行き先のコード（{horizon}日後）</h4>
        <span className="text-[11px] text-[var(--color-text-tertiary)]">上がった場面と下がった場面に分けて、多い順に 8 つ＋その他</span>
      </div>
      {!view ? <Message>この期間の場面はありません。</Message> : (
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          {(['up', 'down'] as const).map((side) => <SideTable key={side} code={code} side={view[side]} horizon={horizon} />)}
        </div>
      )}
    </div>
  )
}

function SideTable({ code, side, horizon }: { code: string; side: StageOutlookSideView; horizon: Horizon }) {
  const faded = side.shortage ? 0.35 : 1
  return (
    <div className="flex min-w-0 flex-col gap-1" data-stage-outlook-side={side.direction}>
      <div className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
        <span className="font-bold" style={{ color: INK[side.direction] }}>{SIDE_LABEL[side.direction]}場面 <span className="num">{count(side.n)}</span> 件</span>
        <span className="num text-[11px] text-[var(--color-text-tertiary)]">（{count(side.nTickers)} 銘柄）</span>
        <span className="num font-bold" style={{ color: INK[side.direction] }}>{percent(side.share)}</span>
      </div>
      {side.shortage && <p className="m-0 text-[11px] font-semibold text-[#92400e]">データ不足：{side.shortage}。棒を薄くしています。</p>}
      {side.n === 0 ? <Message>この側の場面はありません。</Message> : (
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="text-[11px] text-[var(--color-text-tertiary)]">
              <th className="whitespace-nowrap py-1 text-left font-normal">{horizon}日後のコード</th>
              <th className="py-1 text-left font-normal">この側の中の割合</th>
              <th className="py-1 text-right font-normal" />
              <th className="whitespace-nowrap py-1 text-right font-normal sm:pr-2">場面</th>
              <th className="whitespace-nowrap py-1 pl-2 text-right font-normal max-sm:hidden">銘柄</th>
            </tr>
          </thead>
          <tbody>
            {side.rows.map((row) => (
              <tr key={row.nextCode}>
                <td className="py-[3px] pr-2 whitespace-nowrap">
                  <span className="sr-only">{row.nextCode}</span>
                  <StageDigits code={row.nextCode} changed={[...row.nextCode].map((digit, index) => digit !== code[index])} />
                </td>
                <td className="w-full py-[3px] pr-2"><ShareBar share={row.share} color={BAR[side.direction]} opacity={faded} /></td>
                <td className="num py-[3px] pr-2 text-right">{percent(row.share)}</td>
                <td className="num py-[3px] text-right sm:pr-2">{count(row.n)}</td>
                <td className="num py-[3px] pl-2 text-right max-sm:hidden">{count(row.nTickers)}</td>
              </tr>
            ))}
            {side.other && (
              <tr>
                <td className="py-[3px] pr-2 text-[11px] text-[var(--color-text-tertiary)]">その他</td>
                <td className="py-[3px] pr-2"><ShareBar share={side.other.share} color={BAR[side.direction]} opacity={faded} /></td>
                <td className="num py-[3px] pr-2 text-right">{percent(side.other.share)}</td>
                <td className="num py-[3px] text-right sm:pr-2">{count(side.other.n)}</td>
                <td className="num py-[3px] pl-2 text-right max-sm:hidden">—</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  )
}

function ShareBar({ share, color, opacity }: { share: number; color: string; opacity: number }) {
  return (
    <span className="block h-2 min-w-[24px] overflow-hidden sm:min-w-[60px] rounded-[2px] bg-[var(--color-surface-muted)]" aria-hidden="true">
      <span className="block h-full" style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, background: color, opacity }} />
    </span>
  )
}

function Notes({ view, horizon, turnoverFiltered, distribution }: { view: StageOutlookHorizonView | null; horizon: Horizon; turnoverFiltered: boolean; distribution: boolean }) {
  return (
    <div className="flex flex-col gap-2 text-[11px] text-[var(--color-text-tertiary)]">
      {view && (
        <p className="m-0">
          変わらず {count(view.nFlat)} 件（棒に入れない）・除いた {count(view.nExcluded)} 件（売買の無い日が 10 営業日を超えた・N 日後のステージが無い）・場面のある日 {count(view.nDates)} 日
        </p>
      )}
      <p className="m-0 rounded-[4px] bg-[var(--color-surface-muted)] px-2.5 py-1.5 text-[11.5px] text-[var(--color-text-secondary)]">
        <b>断り</b>　探索。過去の参考値で、この銘柄の予測ではない。配当を含まない株価の値動き。{period}、今も上場している銘柄だけ（上場廃止した銘柄をほとんど含まない）。
        {turnoverFiltered && 'その日の売買代金（その日を含む 20 営業日の平均）が 1 億円以上の場面だけ。'}
      </p>
      {distribution && (
        <p className="m-0">
          騰落率：場面の日の終値から、その銘柄の売買のある日で数えて {horizon} 日後の終値まで。区間は −30% 未満・1% きざみ・+30% 以上（62 本）。変わらず（0%）は 0〜+1% の区間に入る（帯には入れない）。真ん中の値と 25〜75%・10〜90% は区間からでなく元の騰落率から。データ不足＝このコードが {STAGE_OUTLOOK_MIN_SCENES} 件未満か {STAGE_OUTLOOK_MIN_TICKERS} 銘柄未満（上下を分けず全体で数える）。
        </p>
      )}
      <p className="m-0">
        数え方：同じ 6 桁が何日も続いた時も 1 日ずつ数える（件数の横に銘柄の数）。N 日後は、その銘柄の売買のある日で数える。変わらず（終値が同じ）は棒に入れない。分割の補正漏れの疑いがある 19 銘柄は除いた。黒い枠＝今のコードと違う桁。データ不足＝その側が {STAGE_OUTLOOK_MIN_SCENES} 件未満か {STAGE_OUTLOOK_MIN_TICKERS} 銘柄未満。
      </p>
    </div>
  )
}
