'use client'

import type { ClusterPoint, Ma25mClusterState } from '@/components/stock/Ma25mMonitorSummary'
import { pctFromHistory, pctYearToDate, yearToDateInfo } from '@/components/stock/PerformanceCard'
import { formatLargeJp, formatPrice, formatSignedPercent, signedTextTone, type SummaryHistory } from '@/lib/stock-summary'
import type { StockQuote } from '@/types/stock'
import { KeyPoints, type KeyPoint } from '@/components/stock/tabs/StockTabFrame'

const daysBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)

/** 最初の画面の 2 年分の値動きが途中から始まるとき、その最初の日と営業日の数（2 年分そろっていれば null）。
 *  上場のほか、取り込みの抜けや長い売買停止でも同じ形になるので、画面では「上場」と言わない（Codex 12/30） */
function listingOf(history: SummaryHistory | null): { date: string; sessions: number } | null {
  const rows = history?.rows ?? []
  const first = rows[0]?.date
  const last = rows.at(-1)?.date
  // 読みの始まり（730 日前）より後から行がある。休みの日のずれを 15 日見る
  return first && last && first > daysBefore(last, 715) ? { date: first, sessions: rows.length } : null
}

function SignedPct({ value }: { value: number | null }) {
  const text = formatSignedPercent(value)
  return <span className={signedTextTone(text)}>{text}</span>
}

/** 2年足の要点 4 つ（⑤ の見本 02 案 A、S4 計画 5-2）。52週の欄・直近の変化率・MACD の欄の値をここに出す。新しい読みは無い */
function ChartKeyPoints({
  quote,
  quoteLoading,
  analysisDate,
  history,
  historyFailed,
  clusters,
}: {
  /** 過去の日はその日の値（technicals は無い） */
  quote: StockQuote | null
  quoteLoading: boolean
  analysisDate: string | null
  /** 最初の画面で 1 回読んだ /api/history（2 年） */
  history: SummaryHistory | null
  historyFailed: boolean
  clusters: Ma25mClusterState
}) {
  const rows = history?.rows ?? []
  const lastDate = rows.at(-1)?.date ?? null
  const listing = listingOf(history)
  // 過去の日の値（analysisReview）は読み込み中と値が無いときを分けて受け取れない
  const quoteReason = quoteLoading ? '読み込み中' : quote ? null : analysisDate ? '読み込み中か、その日の値が無い' : '価格を取得できなかった'

  // 52週の位置（今の 52週の欄と同じ計算。値動きが 52 週に足りないときは最初の日からの高値・安値）
  const [price, high, low] = [quote?.price, quote?.fiftyTwoWeekHigh, quote?.fiftyTwoWeekLow]
  const position = price != null && high != null && low != null && high > low
    ? Math.min(100, Math.max(0, ((price - low) / (high - low)) * 100))
    : null
  const listedSince = listing && lastDate && listing.date > daysBefore(lastDate, 365) ? listing.date : null

  // 騰落 6ヶ月・年初来（直近の変化率の欄の計算を最初の画面の値動きにかける。1日〜3ヶ月は最初の画面の前日比・5/20/60日騰落）
  const sixMonths = rows.length > 0 ? pctFromHistory(rows, 126) : null
  const ytd = rows.length > 0 ? yearToDateInfo(rows) : null

  // 月足 MA の集中帯（今の月足 MA の欄の行。大きい帯から。見本は 1 つ目だけだが、今の行は全部出していたので全部）
  const [band, ...otherBands] = clusters.status === 'ready' ? clusters.clusters : []
  const bandText = (cluster: ClusterPoint) => cluster.periods.map((period) => `${period}M`).join('・')

  const technicals = quote?.technicals
  const macd = technicals?.macd
  const observed = technicals?.averageVolumeObservationCount
  const volumeLabel = `${observed && observed < 30 ? observed : 30}日平均出来高`
  const volume = technicals?.averageVolume30 != null ? `・${volumeLabel} ${formatLargeJp(technicals.averageVolume30)}株` : ''

  const items: KeyPoint[] = [
    {
      label: '52週の位置',
      value: position == null ? null : <span className="num">{position.toFixed(0)}%</span>,
      sub: (
        <>
          {listedSince
            ? `値動きの最初の日（${listedSince}）からの安値 ${formatPrice(low)}〜高値 ${formatPrice(high)} 円で計算（52 週に足りない）・安値比 `
            : `安値 ${formatPrice(low)}〜高値 ${formatPrice(high)} 円・安値比 `}
          <SignedPct value={price != null && low ? (price / low - 1) * 100 : null} />
          {'・高値比 '}
          <SignedPct value={price != null && high ? (price / high - 1) * 100 : null} />
        </>
      ),
      reason: quoteReason ?? (price == null ? '株価が無い' : high == null || low == null ? '52週の高値・安値が無い' : '高値と安値が同じ'),
    },
    {
      label: '騰落 6ヶ月・年初来',
      value: ytd ? <span className="num"><SignedPct value={sixMonths} />・<SignedPct value={pctYearToDate(rows)} /></span> : null,
      sub: ytd && [
        sixMonths == null ? `6ヶ月（126 営業日前）の値が無い${listing ? `（値動きは ${listing.sessions} 営業日分）` : ''}。` : '',
        listing && lastDate && listing.date.slice(0, 4) === lastDate.slice(0, 4) ? '年初来は値動きの最初の日の終値から。' : '',
        `年初来高値 ${formatPrice(ytd.high)} 円（${ytd.highDate ?? '—'}）・安値 ${formatPrice(ytd.low)} 円（${ytd.lowDate ?? '—'}）。1日〜3ヶ月は最初の画面の前日比・5/20/60日騰落`,
      ].join(''),
      reason: historyFailed ? '値動きを読めなかった' : history ? '値動きが無い' : '読み込み中',
    },
    {
      label: '月足 MA の集中帯',
      value: clusters.status !== 'ready' ? null : band ? <span className="num">{formatPrice(band.bandLow)}〜{formatPrice(band.bandHigh)} 円</span> : 'なし',
      sub: `${band ? `${bandText(band)} が集まる${band.isStrong ? '（強）' : ''}` : 'MA が集まる帯は無い'}${otherBands
        .map((cluster) => `・${bandText(cluster)} ${formatPrice(cluster.bandLow)}〜${formatPrice(cluster.bandHigh)} 円${cluster.isStrong ? '（強）' : ''}`).join('')}・暫定（形成中の月を含む）`,
      reason: clusters.status === 'loading' ? '読み込み中' : clusters.status === 'failed' ? '月足 MA を取得できなかった（下の欄で再読込）' : '月足 MA の算出履歴が足りない',
    },
    {
      label: 'MACD（12・26・9）',
      value: macd ? (
        <span style={{ color: macd.relation === 'golden' ? 'var(--color-market-red)' : macd.relation === 'dead' ? 'var(--color-market-blue)' : undefined }}>
          {macd.relation === 'golden' ? 'ゴールデンクロス側' : macd.relation === 'dead' ? 'デッドクロス側' : '中立'}
        </span>
      ) : null,
      sub: macd && `${macd.lastCrossDate ? `直近 ${macd.lastCrossType === 'golden' ? 'GC' : 'DC'} ${macd.lastCrossDate}` : `MACD ${macd.value.toFixed(2)} / Signal ${macd.signal.toFixed(2)}`}${volume}`,
      // MACD が無い日も、前の「市場データ」の欄にあった平均出来高は出す（別の agent の見直し・Codex 12/30）
      reason: `${quoteReason ?? (analysisDate ? '過去の日は計算していない' : '日足の値が足りない')}${volume}`,
    },
  ]
  return <KeyPoints items={items} />
}

export { ChartKeyPoints, listingOf }
