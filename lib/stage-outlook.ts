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
] as const

/** 6 本のステージから 6 桁のコード。1〜6 でない値（NULL を含む）の桁は '-'。 */
export function stageOutlookCode(stages: readonly (number | null | undefined)[]): string {
  return stages.map((stage) => (Number.isInteger(stage) && stage! >= 1 && stage! <= 6 ? String(stage) : '-')).join('')
}

/** 銘柄の 1 日。dayIndex は営業日の通し番号（ohlcv_daily にある日を順に数えたもの）。code は daily_snapshots が無い日は null。 */
export type StageOutlookDay = { dayIndex: number; date: string; close: number; code: string | null }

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

/**
 * 銘柄ごとに addTicker を呼ぶ（同じ銘柄を 2 回渡さない）。銘柄の数は、銘柄が替わったときに 1 足して数えるので、
 * 銘柄ごとの集まりを持たない。日の数は営業日の通し番号の印（1 日 1 ビット）で数える。
 */
export class StageOutlookAccumulator {
  private readonly summary = new Map<string, SummaryCell>()
  private readonly next = new Map<string, NextCell>()
  private readonly seenTickers = new Set<string>()
  scenes = 0

  constructor(private readonly calendarSize: number) {}

  addTicker(ticker: string, days: readonly StageOutlookDay[]): void {
    if (this.seenTickers.has(ticker)) throw new Error(`stage outlook: ${ticker} was added twice`)
    this.seenTickers.add(ticker)
    for (let index = 1; index < days.length; index += 1) {
      if (days[index].date <= days[index - 1].date) throw new Error(`stage outlook: ${ticker} days are not in date order`)
    }
    // gapBefore[k]: k 本目の前の日から k 本目までの間で、売買の無かった営業日の数
    const gapBefore = days.map((day, k) => (k === 0 ? 0 : day.dayIndex - days[k - 1].dayIndex - 1))
    for (let i = 0; i < days.length; i += 1) {
      const scene = days[i]
      if (scene.code == null || scene.code.includes('-')) continue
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
