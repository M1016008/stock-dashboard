// 個別銘柄の最初の画面の「チャート」と「6ステージ」（③ S2、見本 stock-page.dc.html）で使う、計算だけの関数。
// 画面（components/stock/StockChartStagePanels.tsx・DailyStageBand.tsx）と試験からだけ使う。DB・定期処理は使わない。

import { getStageTransitionInfo, STAGE_LABELS, type StageTransitionDirection } from '@/lib/hex-stage'
import { formatPrice } from '@/lib/stock-summary'

/**
 * チャートの凡例の移動平均の値。株価と同じ書き方で、直近の終値がすべて整数の銘柄（呼値に小数が無い）は整数に丸める。
 * 呼値 0.1・0.5 円の銘柄は整数の終値の日もあるので、最後の 1 本でなく直近の何本かで決める（日によって書き方が変わらない）
 * （決まり 2.4「株価は小数なし。呼値に小数があるときだけ 1 桁」、見本。⑤の読み 12/30）
 */
export function formatMovingAverage(value: number | null, recentCloses: ReadonlyArray<number | null | undefined>): string {
  const closes = recentCloses.filter((close): close is number => close != null && Number.isFinite(close))
  return formatPrice(value != null && closes.length > 0 && closes.every((close) => Number.isInteger(close)) ? Math.round(value) : value)
}

/** 6 桁の並び（日A 日B｜週A 週B｜月A 月B）。key は /api/stage-history の 1 行の列名 */
export const STAGE_CODE_AXES = [
  { key: 'daily_a_stage', label: '日A' },
  { key: 'daily_b_stage', label: '日B' },
  { key: 'weekly_a_stage', label: '週A' },
  { key: 'weekly_b_stage', label: '週B' },
  { key: 'monthly_a_stage', label: '月A' },
  { key: 'monthly_b_stage', label: '月B' },
] as const

export type StageCodeKey = (typeof STAGE_CODE_AXES)[number]['key']
export type StageCodeEntry = { date: string } & Record<StageCodeKey, number | null>

/** 1〜6 はその数字、ほか（足りなくて未判定）は '-' */
export function stageDigit(value: number | null | undefined): string {
  return value != null && Number.isInteger(value) && value >= 1 && value <= 6 ? String(value) : '-'
}

export function stageCodeOf(entry: StageCodeEntry): string {
  return STAGE_CODE_AXES.map(({ key }) => stageDigit(entry[key])).join('')
}

interface CodeRun { code: string; start: number; end: number }

function codeRuns(entries: readonly StageCodeEntry[]): CodeRun[] {
  const runs: CodeRun[] = []
  entries.forEach((entry, index) => {
    const code = stageCodeOf(entry)
    const last = runs[runs.length - 1]
    if (last && last.code === code) last.end = index
    else runs.push({ code, start: index, end: index })
  })
  return runs
}

export interface StageCodeRun {
  code: string
  startDate: string
  /** 続いた営業日の数（この銘柄の記録がある日を数える。始まりの日を含む） */
  length: number
  /** 読んだ期間の最初の日から続いている（本当はもっと前から）。「N営業日以上」と出す */
  truncated: boolean
}

/**
 * 今の 6 桁がいつから何営業日続いているか。entries は日付の古い順。
 * windowFull は「API の上限の件数を読めた」（= もっと前の日がある）。上限に届かないときは、最初の日が本当の始まり。
 */
export function currentStageRun(entries: readonly StageCodeEntry[], windowFull: boolean): StageCodeRun | null {
  const run = codeRuns(entries).at(-1)
  if (!run) return null
  return {
    code: run.code,
    startDate: entries[run.start].date,
    length: run.end - run.start + 1,
    truncated: windowFull && run.start === 0,
  }
}

export interface StageDigitChange {
  axis: string
  from: number | null
  to: number | null
  /** 改善・悪化は lib/hex-stage.ts の正本で決める（変わった桁だけで判定） */
  direction: StageTransitionDirection
}

export interface StageCodeTransition {
  date: string
  from: string
  to: string
  /** 6 桁それぞれ、変わったか（黒枠） */
  changed: boolean[]
  changes: StageDigitChange[]
  previousLength: number
  previousTruncated: boolean
  /** この状態が続いた営業日。current は今も続いている */
  length: number
  current: boolean
}

/** 6 桁が変わった所を新しい順に limit 件。前の状態とこの状態の長さ（営業日）も付ける */
export function recentStageTransitions(
  entries: readonly StageCodeEntry[],
  windowFull: boolean,
  limit = 2,
): StageCodeTransition[] {
  const runs = codeRuns(entries)
  const transitions: StageCodeTransition[] = []
  for (let index = runs.length - 1; index >= 1 && transitions.length < limit; index -= 1) {
    const run = runs[index]
    const previous = runs[index - 1]
    const before = entries[previous.end]
    const after = entries[run.start]
    const changed = STAGE_CODE_AXES.map((_, digit) => run.code[digit] !== previous.code[digit])
    transitions.push({
      date: after.date,
      from: previous.code,
      to: run.code,
      changed,
      changes: STAGE_CODE_AXES.flatMap(({ key, label }, digit) => {
        if (!changed[digit]) return []
        const from = stageDigit(before[key]) === '-' ? null : before[key]
        const to = stageDigit(after[key]) === '-' ? null : after[key]
        return [{ axis: label, from, to, direction: getStageTransitionInfo(from, to)?.direction ?? 'invalid' }]
      }),
      previousLength: previous.end - previous.start + 1,
      previousTruncated: windowFull && previous.start === 0,
      length: run.end - run.start + 1,
      current: index === runs.length - 1,
    })
  }
  return transitions
}

/**
 * 6 桁を 1 行で。全部同じなら「すべて「1 安定上昇期」」、4 つ以上が同じなら違う桁だけを書き、
 * ほかは多い順に数を並べる。呼び名は lib/hex-stage.ts の STAGE_LABELS（見本の呼び名は使わない）。
 */
export function summarizeStageCode(code: string): string {
  const digits = [...code]
  const name = (digit: string) => `「${digit} ${STAGE_LABELS[Number(digit)]}」`
  const counts = new Map<string, number>()
  for (const digit of digits) if (digit !== '-') counts.set(digit, (counts.get(digit) ?? 0) + 1)
  if (counts.size === 0) return '判定できる足がありません'
  const missing = digits.flatMap((digit, index) => (digit === '-' ? [STAGE_CODE_AXES[index].label] : []))
  const note = missing.length > 0 ? `（${missing.join('・')}は未判定）` : ''
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || digits.indexOf(a[0]) - digits.indexOf(b[0]))
  const [top, topCount] = groups[0]
  if (groups.length === 1) return `${missing.length === 0 ? 'すべて' : ''}${name(top)}${note}`
  if (topCount >= 4) {
    const others = groups.slice(1).map(([digit]) => {
      const axes = digits.flatMap((value, index) => (value === digit ? [STAGE_CODE_AXES[index].label] : []))
      return `${axes.join('・')}${name(digit)}`
    })
    return `${others.join('・')}、ほかは${name(top)}${note}`
  }
  return `${groups.map(([digit, count]) => `${name(digit)}${count}つ`).join('・')}${note}`
}

/** 'YYYY-MM-DD' → 'MM/DD'。基準の日と年が違うときは 'YYYY/MM/DD' */
export function formatStageDate(date: string, referenceDate: string | null): string {
  const [year, month, day] = date.split('-')
  return referenceDate && referenceDate.slice(0, 4) !== year ? `${year}/${month}/${day}` : `${month}/${day}`
}

export interface StageBandLayout {
  /** 足を描く幅（右の価格の目盛りを除く、px） */
  plotWidth: number
  /** 足 1 本の間隔（px） */
  barSpacing: number
  /** 足の日付 → 足の真ん中の x（px）。見えていない足は 0〜plotWidth の外 */
  xByDate: ReadonlyMap<string, number>
}

export interface StageBandSegment {
  stage: number
  startDate: string
  endDate: string
  x: number
  width: number
}

/**
 * 日足ステージの帯の区切り。チャートの足の位置（layout）に合わせ、同じステージの続く日を 1 つにまとめる。
 * チャートに無い日・未判定の日・見えていない日は切れ目にする（前の日の色で埋めない）。
 */
export function buildStageBandSegments(
  entries: ReadonlyArray<{ date: string; stage: number | null }>,
  layout: StageBandLayout,
): StageBandSegment[] {
  const half = layout.barSpacing / 2
  const segments: StageBandSegment[] = []
  let open = false
  let lastCenter = 0
  for (const entry of entries) {
    const center = layout.xByDate.get(entry.date)
    const stage = stageDigit(entry.stage) === '-' ? null : entry.stage
    const left = center == null ? 0 : Math.max(0, center - half)
    const right = center == null ? 0 : Math.min(layout.plotWidth, center + half)
    if (center == null || stage == null || right <= left) {
      open = false
      continue
    }
    const last = segments[segments.length - 1]
    // 隣の足のときだけつなぐ（チャートに足があるのにステージの行が無い日をはさむと、足 1 本分より離れる）
    if (open && last.stage === stage && center - lastCenter <= layout.barSpacing * 1.5) {
      last.endDate = entry.date
      last.width = right - last.x
    } else {
      segments.push({ stage, startDate: entry.date, endDate: entry.date, x: left, width: right - left })
      open = true
    }
    lastCenter = center
  }
  return segments
}
