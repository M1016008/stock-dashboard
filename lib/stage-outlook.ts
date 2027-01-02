// 個別銘柄の「次の 6 ステージの見込み」第 1 段（計画書 (b) plan-next-stage-outlook-20261220.md）の数え方と表。
// 2016-11-01〜2022-12-30 の日本株の場面（6 桁のコードがそろう銘柄×日）ごとに、その銘柄の売買のある日で数えて
// 10 本目・20 本目の日のコードと、終値が上がったか下がったかを数える。数え方は手順 0（12/20、12/14 の写し）の
// 問い合わせ b2-outlook.sql と同じ:
//   - 場面は ohlcv_daily の行（2022-12-30 まで）。その日の daily_snapshots の 6 本がすべて 1〜6 のときだけ。
//   - N 本目が 2022-12-30 より後（読んだ行に無い）なら数えない。
//   - その日から N 本目までの間に、売買の無い営業日が 10 日を超えて続けば除く（営業日は ohlcv_daily にある日）。
//   - N 本目の日の daily_snapshots が無ければ除く。決まらない桁は「-」としたコードで数える。
//   - 終値が上がった・下がった・同じ（変わらず。件数だけ）。分割の補正漏れの 19 銘柄は読まない。
// scripts/build-stage-outlook.ts が 1 回だけ作る。毎日の処理には入れない。

// migrate.ts から読まれるので、相対のパスで読む（lib/stage-distribution.ts と同じ）
import { DISCOVERY_END, JP_SPLIT_EXCLUDED_TICKERS } from './research/discovery-period'

// 定義の版。上場廃止の銘柄を含むデータで作り直すときは、版を替えて前の版と並べて置く。
export const STAGE_OUTLOOK_DEFINITION = 'v1-2016-11..2022-12'
export const STAGE_OUTLOOK_START = '2016-11-01'
export const STAGE_OUTLOOK_END = DISCOVERY_END
export const STAGE_OUTLOOK_HORIZONS = [10, 20] as const
export const STAGE_OUTLOOK_MAX_GAP_DAYS = 10
export const STAGE_OUTLOOK_EXCLUDED_TICKERS: readonly string[] = JP_SPLIT_EXCLUDED_TICKERS
export const STAGE_OUTLOOK_BUILD_JOB_TYPE = 'stage_outlook_build'

export const STAGE_OUTLOOK_STAGE_COLUMNS = [
  'daily_a_stage', 'daily_b_stage', 'weekly_a_stage', 'weekly_b_stage', 'monthly_a_stage', 'monthly_b_stage',
] as const

export type StageOutlookDirection = 'up' | 'down'

// ─── v2: 売買代金 1 億円以上の場面だけ・騰落率の分布（計画書 2、1/2 sixstage-plan の「共通」「2」） ───
// v1 の数え方と行は変えない。v2 は別の definition で、上下・次の 6 桁を v1 と同じ表に、分布を新しい 2 つの表に入れる。
export const STAGE_OUTLOOK_V2_DEFINITION = 'v2-2016-11..2022-12-turnover1e8'
export const STAGE_OUTLOOK_DEFINITIONS = [STAGE_OUTLOOK_DEFINITION, STAGE_OUTLOOK_V2_DEFINITION] as const
export type StageOutlookDefinition = (typeof STAGE_OUTLOOK_DEFINITIONS)[number]
/** 6 桁を足した「全部の場面」。分布の 2 つの表にだけ入れる（summary に入れると全コードの SUM が二重になる） */
export const STAGE_OUTLOOK_ALL_CODE = 'ALL'
export const STAGE_OUTLOOK_TURNOVER_MIN_YEN = 100_000_000
export const STAGE_OUTLOOK_TURNOVER_WINDOW = 20
/** 騰落率の区間。bin は −31（−30% 未満）、−30..29（[k%, k+1%)）、30（+30% 以上）。0% ちょうどは bin 0（[0%, 1%)） */
export const STAGE_OUTLOOK_RETURN_BIN_MIN = -31
export const STAGE_OUTLOOK_RETURN_BIN_MAX = 30
export const STAGE_OUTLOOK_QUANTILES = [0.1, 0.25, 0.5, 0.75, 0.9] as const

/**
 * その日の終わりに分かる売買代金の決まり（1 か所）。その銘柄の、その日を含む直近 20 行の終値×出来高の平均が 1 億円以上
 * （ちょうどは入る）。サイトのステージの移り変わり（lib/queries/stage-transition-scanner.ts の avg_turnover）と同じ形で、
 * 20 行に足りない日はある行だけで平均し、出来高の無い行は平均に入れない（SQL の AVG と同じ）。平均できる行が無い日は外す。ohlcv_daily の終値と出来高は分割の調整を同じ向きにかけている（lib/jquants.ts の AdjC・AdjVo、
 * scripts/batch-ohlcv.ts の後からの調整は終値×係数・出来高÷係数）ので、掛けた値は調整前の売買代金と同じになる。
 * 売買代金の定義は②の確かめで替わりうる。替えるときはここだけを直し、definition の版を上げる。
 */
export function stageOutlookTurnoverEligible(days: readonly Pick<StageOutlookDay, 'close' | 'volume'>[]): boolean[] {
  const value = (k: number) => {
    const volume = days[k].volume
    const traded = volume == null ? Number.NaN : days[k].close * volume
    return Number.isFinite(traded) ? traded : null
  }
  const eligible = new Array<boolean>(days.length).fill(false)
  let sum = 0
  let count = 0
  for (let i = 0; i < days.length; i += 1) {
    const added = value(i)
    if (added != null) { sum += added; count += 1 }
    if (i >= STAGE_OUTLOOK_TURNOVER_WINDOW) {
      const dropped = value(i - STAGE_OUTLOOK_TURNOVER_WINDOW)
      if (dropped != null) { sum -= dropped; count -= 1 }
    }
    eligible[i] = count > 0 && sum / count >= STAGE_OUTLOOK_TURNOVER_MIN_YEN
  }
  return eligible
}

/** 騰落率（%）の区間。割り算の小さな誤差で 1% ちょうどが 0.99999 になるのを避けるため、1e-9 だけ足してから切り下げる */
export function stageOutlookReturnBin(returnPct: number): number {
  if (returnPct < -30) return STAGE_OUTLOOK_RETURN_BIN_MIN
  if (returnPct >= 30) return STAGE_OUTLOOK_RETURN_BIN_MAX
  return Math.max(-30, Math.min(29, Math.floor(returnPct + 1e-9)))
}

/** 並べた値の分位（線形補間。研究の quantile・numpy の既定と同じ） */
export function stageOutlookQuantile(sorted: ArrayLike<number>, p: number): number | null {
  if (sorted.length === 0) return null
  const h = (sorted.length - 1) * p
  const lo = Math.floor(h)
  const hi = Math.min(sorted.length - 1, lo + 1)
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo])
}

// 本番の定期処理は SKIP_SCHEMA_ENSURE=1 で migrate が動かないので、作る道具も同じ文で表を作る。
export const STAGE_OUTLOOK_DDL = [
  `CREATE TABLE IF NOT EXISTS stage_code_outlook_summary (
    definition TEXT NOT NULL,
    code TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    n_up INTEGER NOT NULL,
    n_down INTEGER NOT NULL,
    n_flat INTEGER NOT NULL,
    n_tickers_up INTEGER NOT NULL,
    n_tickers_down INTEGER NOT NULL,
    n_dates INTEGER NOT NULL,
    n_excluded INTEGER NOT NULL,
    built_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (definition, code, horizon_days)
  )`,
  `CREATE TABLE IF NOT EXISTS stage_code_outlook_next (
    definition TEXT NOT NULL,
    code TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('up', 'down')),
    next_code TEXT NOT NULL,
    n INTEGER NOT NULL,
    n_tickers INTEGER NOT NULL,
    PRIMARY KEY (definition, code, horizon_days, direction, next_code)
  )`,
  // v2 から: 騰落率の区間の件数（code は 6 桁か 'ALL'）
  `CREATE TABLE IF NOT EXISTS stage_code_outlook_return_bins (
    definition TEXT NOT NULL,
    code TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    bin INTEGER NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (definition, code, horizon_days, bin)
  )`,
  // v2 から: 6 桁×期間ごとの件数・銘柄数（重なりなし）・分位（%、線形補間）
  `CREATE TABLE IF NOT EXISTS stage_code_outlook_return_summary (
    definition TEXT NOT NULL,
    code TEXT NOT NULL,
    horizon_days INTEGER NOT NULL,
    n INTEGER NOT NULL,
    n_tickers INTEGER NOT NULL,
    p10 REAL, p25 REAL, p50 REAL, p75 REAL, p90 REAL,
    built_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (definition, code, horizon_days)
  )`,
] as const

/** 6 本のステージから 6 桁のコード。1〜6 でない値（NULL を含む）の桁は '-'。 */
export function stageOutlookCode(stages: readonly (number | null | undefined)[]): string {
  return stages.map((stage) => (Number.isInteger(stage) && stage! >= 1 && stage! <= 6 ? String(stage) : '-')).join('')
}

/** 銘柄の 1 日。dayIndex は営業日の通し番号（ohlcv_daily にある日を順に数えたもの）。code は daily_snapshots が無い日は null。 */
export type StageOutlookDay = { dayIndex: number; date: string; close: number; code: string | null; volume?: number | null }

export type StageOutlookSummaryRow = {
  code: string; horizonDays: number
  nUp: number; nDown: number; nFlat: number; nTickersUp: number; nTickersDown: number; nDates: number; nExcluded: number
}
export type StageOutlookNextRow = {
  code: string; horizonDays: number; direction: StageOutlookDirection; nextCode: string; n: number; nTickers: number
}

type SummaryCell = {
  nUp: number; nDown: number; nFlat: number; nTickersUp: number; nTickersDown: number; nExcluded: number
  lastTickerUp: string | null; lastTickerDown: string | null; dates: Uint8Array
}
type NextCell = { n: number; nTickers: number; lastTicker: string | null }

export type StageOutlookReturnBinRow = { code: string; horizonDays: number; bin: number; n: number }
export type StageOutlookReturnSummaryRow = {
  code: string; horizonDays: number; n: number; nTickers: number
  p10: number | null; p25: number | null; p50: number | null; p75: number | null; p90: number | null
}
type ReturnCell = { values: Float32Array; n: number; bins: Map<number, number>; nTickers: number; lastTicker: string | null }

export type StageOutlookAccumulatorOptions = Readonly<{
  /** v2: 売買代金の決まりに当てはまる場面だけを数え、騰落率の分布も持つ */
  definition?: StageOutlookDefinition
  /** この日より前の行は、平均や N 本先のためだけに読み、場面にしない */
  sceneFrom?: string
}>

/**
 * 銘柄ごとに addTicker を呼ぶ（同じ銘柄を 2 回渡さない）。銘柄の数は、銘柄が替わったときに 1 足して数えるので、
 * 銘柄ごとの集まりを持たない。日の数は営業日の通し番号の印（1 日 1 ビット）で数える。
 */
export class StageOutlookAccumulator {
  private readonly summary = new Map<string, SummaryCell>()
  private readonly next = new Map<string, NextCell>()
  private readonly seenTickers = new Set<string>()
  private readonly returns = new Map<string, ReturnCell>()
  private readonly v2: boolean
  private readonly sceneFrom: string | null
  scenes = 0

  constructor(private readonly calendarSize: number, options: StageOutlookAccumulatorOptions = {}) {
    this.v2 = options.definition === STAGE_OUTLOOK_V2_DEFINITION
    this.sceneFrom = options.sceneFrom ?? null
  }

  /** 分布のために持っている騰落率の数（メモリの見張り用。1 つ 4 バイト） */
  get returnValueCount(): number {
    let count = 0
    for (const cell of this.returns.values()) count += cell.n
    return count
  }

  addTicker(ticker: string, days: readonly StageOutlookDay[]): void {
    if (this.seenTickers.has(ticker)) throw new Error(`stage outlook: ${ticker} was added twice`)
    this.seenTickers.add(ticker)
    for (let index = 1; index < days.length; index += 1) {
      if (days[index].date <= days[index - 1].date) throw new Error(`stage outlook: ${ticker} days are not in date order`)
    }
    // gapBefore[k]: k 本目の前の日から k 本目までの間で、売買の無かった営業日の数
    const gapBefore = days.map((day, k) => (k === 0 ? 0 : day.dayIndex - days[k - 1].dayIndex - 1))
    const turnoverOk = this.v2 ? stageOutlookTurnoverEligible(days) : null
    for (let i = 0; i < days.length; i += 1) {
      const scene = days[i]
      if (scene.code == null || scene.code.includes('-')) continue
      if (this.sceneFrom !== null && scene.date < this.sceneFrom) continue
      if (turnoverOk && !turnoverOk[i]) continue
      this.scenes += 1
      for (const horizon of STAGE_OUTLOOK_HORIZONS) {
        const j = i + horizon
        if (j >= days.length) continue // N 本目が期間の外
        const cell = this.summaryCell(scene.code, horizon)
        let gap = 0
        for (let k = i + 1; k <= j; k += 1) gap = Math.max(gap, gapBefore[k])
        const target = days[j]
        if (gap > STAGE_OUTLOOK_MAX_GAP_DAYS || target.code == null) {
          cell.nExcluded += 1
          continue
        }
        cell.dates[scene.dayIndex >> 3] |= 1 << (scene.dayIndex & 7)
        if (this.v2) {
          // 「変わらず」も分布に入れる（0% は bin 0）
          const returnPct = (target.close / scene.close - 1) * 100
          this.addReturn(scene.code, horizon, returnPct, ticker)
          this.addReturn(STAGE_OUTLOOK_ALL_CODE, horizon, returnPct, ticker)
        }
        if (target.close === scene.close) {
          cell.nFlat += 1
          continue
        }
        const direction: StageOutlookDirection = target.close > scene.close ? 'up' : 'down'
        if (direction === 'up') {
          cell.nUp += 1
          if (cell.lastTickerUp !== ticker) { cell.nTickersUp += 1; cell.lastTickerUp = ticker }
        } else {
          cell.nDown += 1
          if (cell.lastTickerDown !== ticker) { cell.nTickersDown += 1; cell.lastTickerDown = ticker }
        }
        const key = `${scene.code}|${horizon}|${direction}|${target.code}`
        let nextCell = this.next.get(key)
        if (!nextCell) { nextCell = { n: 0, nTickers: 0, lastTicker: null }; this.next.set(key, nextCell) }
        nextCell.n += 1
        if (nextCell.lastTicker !== ticker) { nextCell.nTickers += 1; nextCell.lastTicker = ticker }
      }
    }
  }

  private addReturn(code: string, horizon: number, returnPct: number, ticker: string): void {
    const key = `${code}|${horizon}`
    let cell = this.returns.get(key)
    if (!cell) {
      cell = { values: new Float32Array(16), n: 0, bins: new Map(), nTickers: 0, lastTicker: null }
      this.returns.set(key, cell)
    }
    if (cell.n === cell.values.length) {
      const grown = new Float32Array(cell.values.length * 2)
      grown.set(cell.values)
      cell.values = grown
    }
    cell.values[cell.n] = returnPct
    cell.n += 1
    const bin = stageOutlookReturnBin(returnPct)
    cell.bins.set(bin, (cell.bins.get(bin) ?? 0) + 1)
    // 銘柄ごとに続けて渡すので、銘柄が替わったときに 1 足せば重なりなしの数になる（ALL も同じ）
    if (cell.lastTicker !== ticker) { cell.nTickers += 1; cell.lastTicker = ticker }
  }

  returnBinRows(): StageOutlookReturnBinRow[] {
    const rows: StageOutlookReturnBinRow[] = []
    for (const [key, cell] of this.returns) {
      const [code, horizon] = key.split('|')
      for (const [bin, n] of cell.bins) rows.push({ code, horizonDays: Number(horizon), bin, n })
    }
    return rows.sort((a, b) => a.code.localeCompare(b.code) || a.horizonDays - b.horizonDays || a.bin - b.bin)
  }

  returnSummaryRows(): StageOutlookReturnSummaryRow[] {
    return [...this.returns].map(([key, cell]) => {
      const [code, horizon] = key.split('|')
      const sorted = cell.values.subarray(0, cell.n).sort()
      const [p10, p25, p50, p75, p90] = STAGE_OUTLOOK_QUANTILES.map((p) => stageOutlookQuantile(sorted, p))
      return { code, horizonDays: Number(horizon), n: cell.n, nTickers: cell.nTickers, p10, p25, p50, p75, p90 }
    }).sort((a, b) => a.code.localeCompare(b.code) || a.horizonDays - b.horizonDays)
  }

  private summaryCell(code: string, horizon: number): SummaryCell {
    const key = `${code}|${horizon}`
    let cell = this.summary.get(key)
    if (!cell) {
      cell = {
        nUp: 0, nDown: 0, nFlat: 0, nTickersUp: 0, nTickersDown: 0, nExcluded: 0,
        lastTickerUp: null, lastTickerDown: null, dates: new Uint8Array(Math.ceil(this.calendarSize / 8)),
      }
      this.summary.set(key, cell)
    }
    return cell
  }

  summaryRows(): StageOutlookSummaryRow[] {
    return [...this.summary].map(([key, cell]) => {
      const [code, horizon] = key.split('|')
      let nDates = 0
      for (const byte of cell.dates) for (let bit = byte; bit; bit &= bit - 1) nDates += 1
      return {
        code, horizonDays: Number(horizon), nUp: cell.nUp, nDown: cell.nDown, nFlat: cell.nFlat,
        nTickersUp: cell.nTickersUp, nTickersDown: cell.nTickersDown, nDates, nExcluded: cell.nExcluded,
      }
    }).sort((a, b) => a.code.localeCompare(b.code) || a.horizonDays - b.horizonDays)
  }

  nextRows(): StageOutlookNextRow[] {
    return [...this.next].map(([key, cell]) => {
      const [code, horizon, direction, nextCode] = key.split('|')
      return { code, horizonDays: Number(horizon), direction: direction as StageOutlookDirection, nextCode, n: cell.n, nTickers: cell.nTickers }
    }).sort((a, b) => a.code.localeCompare(b.code) || a.horizonDays - b.horizonDays
      || a.direction.localeCompare(b.direction) || a.nextCode.localeCompare(b.nextCode))
  }
}
