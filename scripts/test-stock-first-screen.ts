// ③ S2：個別銘柄の最初の画面の「チャート」と「6ステージ」。lib/stock-first-screen.ts の計算と、画面の作りを読む試験。
// DB・API は使わない（計算は作った行だけ、画面はソースを読むだけ）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  buildStageBandSegments,
  currentStageRun,
  formatMovingAverage,
  formatStageDate,
  recentStageTransitions,
  stageCodeOf,
  stageDigit,
  summarizeStageCode,
  type StageCodeEntry,
} from '../lib/stock-first-screen'

// 凡例の移動平均：最後の終値が整数の銘柄は整数、小数のある銘柄は 1 桁、無ければ「—」（決まり 2.4・見本。⑤の読み 12/30）
assert.equal(formatMovingAverage(2812.4, [2790, 2800]), '2,812')
assert.equal(formatMovingAverage(2812.6, [2800]), '2,813')
assert.equal(formatMovingAverage(645.53, [645.5]), '645.5')
assert.equal(formatMovingAverage(null, [2800]), '—')
assert.equal(formatMovingAverage(2812.4, []), '2,812.4')
assert.equal(formatMovingAverage(2812.4, [null, undefined]), '2,812.4')
// 呼値 0.5 円の銘柄で最後の終値が整数の日も、直近に小数があれば 1 桁のまま（日によって書き方を変えない）
assert.equal(formatMovingAverage(2812.45, [2799.5, 2800]), '2,812.5')
assert.equal(formatMovingAverage(2812.45, [2800, 2800.5, 2800]), '2,812.5')

const KEYS = ['daily_a_stage', 'daily_b_stage', 'weekly_a_stage', 'weekly_b_stage', 'monthly_a_stage', 'monthly_b_stage'] as const
// '211111' の形の 6 桁から 1 行を作る（'-' は未判定 = null）
const row = (date: string, code: string): StageCodeEntry => Object.assign(
  { date },
  Object.fromEntries(KEYS.map((key, index) => [key, code[index] === '-' ? null : Number(code[index])])),
) as unknown as StageCodeEntry
const rows = (codes: string[]) => codes.map((code, index) => row(`2026-10-${String(index + 1).padStart(2, '0')}`, code))

// 6 桁
assert.equal(stageDigit(3), '3')
for (const value of [null, undefined, 0, 7, 2.5, Number.NaN]) assert.equal(stageDigit(value), '-')
assert.equal(stageCodeOf(row('2026-10-01', '21-456')), '21-456')

// 続いた日数：始まりの日を含めて数える。上限まで読めたときだけ、最初の日から続く状態を「以上」にする
const sample = rows(['111111', '211111', '211111', '111111', '111111', '111111'])
assert.deepEqual(currentStageRun(sample, false), { code: '111111', startDate: '2026-10-04', length: 3, truncated: false })
assert.equal(currentStageRun(sample, true)?.truncated, false, '途中で始まった状態は「以上」にしない')
assert.deepEqual(currentStageRun(rows(['444444', '444444']), true), { code: '444444', startDate: '2026-10-01', length: 2, truncated: true })
assert.equal(currentStageRun(rows(['444444', '444444']), false)?.truncated, false, '上限に届かない = 最初の日が本当の始まり')
assert.equal(currentStageRun([], true), null)

// 直前の遷移：新しい順に 2 件、変わった桁、変わった桁ごとの向き（lib/hex-stage.ts の正本）、前の状態とこの状態の長さ
const [latest, older, ...rest] = recentStageTransitions(sample, true)
assert.equal(rest.length, 0)
assert.equal(latest.date, '2026-10-04')
assert.equal(latest.from, '211111')
assert.equal(latest.to, '111111')
assert.deepEqual(latest.changed, [true, false, false, false, false, false])
assert.deepEqual(latest.changes, [{ axis: '日A', from: 2, to: 1, direction: 'improve' }])
assert.deepEqual([latest.previousLength, latest.previousTruncated, latest.length, latest.current], [2, false, 3, true])
assert.deepEqual(older.changes, [{ axis: '日A', from: 1, to: 2, direction: 'deteriorate' }])
assert.deepEqual([older.previousLength, older.previousTruncated, older.length, older.current], [1, true, 2, false], '一番古い状態は上限まで読めたら「以上」')
assert.equal(recentStageTransitions(sample, false)[1].previousTruncated, false)
assert.equal(recentStageTransitions(sample, true, 1).length, 1)
const multi = recentStageTransitions(rows(['613111', '132111', '13211-']), false)
assert.deepEqual(multi[1].changes.map((change) => [change.axis, change.direction]), [['日A', 'improve'], ['日B', 'jump_deteriorate'], ['週A', 'improve']], '6→1・3→2 は改善、1→3 は飛び越し')
assert.deepEqual(multi[0].changes, [{ axis: '月B', from: 1, to: null, direction: 'invalid' }], '未判定になった桁は「不明」')
assert.deepEqual(recentStageTransitions(rows(['111111', '111111']), true), [])

// 1 行の要約：呼び名は STAGE_LABELS（見本の「安定上昇」「上昇の終わり」は使わない）
assert.equal(summarizeStageCode('111111'), 'すべて「1 安定上昇期」')
assert.equal(summarizeStageCode('211111'), '日A「2 上昇変化期①」、ほかは「1 安定上昇期」')
assert.equal(summarizeStageCode('221111'), '日A・日B「2 上昇変化期①」、ほかは「1 安定上昇期」')
assert.equal(summarizeStageCode('231111'), '日A「2 上昇変化期①」・日B「3 下降変化期①」、ほかは「1 安定上昇期」')
assert.equal(summarizeStageCode('432211'), '「2 上昇変化期①」2つ・「1 安定上昇期」2つ・「4 安定下降期」1つ・「3 下降変化期①」1つ')
assert.equal(summarizeStageCode('11111-'), '「1 安定上昇期」（月Bは未判定）')
assert.equal(summarizeStageCode('------'), '判定できる足がありません')

// 日付：基準の日と同じ年は月/日
assert.equal(formatStageDate('2026-10-28', '2026-11-10'), '10/28')
assert.equal(formatStageDate('2025-12-26', '2026-01-09'), '2025/12/26')
assert.equal(formatStageDate('2026-10-28', null), '10/28')

// 帯：足の位置に合わせて同じステージをまとめる。チャートに無い日・未判定・見えない日は切れ目、端で切る
const xByDate = new Map([['d1', -5], ['d2', 5], ['d3', 15], ['d4', 25], ['d6', 45], ['d7', 55], ['d8', 65]])
const band = (stages: Array<[string, number | null]>, plotWidth = 60) =>
  buildStageBandSegments(stages.map(([date, stage]) => ({ date, stage })), { plotWidth, barSpacing: 10, xByDate })
assert.deepEqual(band([['d2', 1], ['d3', 1], ['d4', 2]]), [
  { stage: 1, startDate: 'd2', endDate: 'd3', x: 0, width: 20 },
  { stage: 2, startDate: 'd4', endDate: 'd4', x: 20, width: 10 },
])
assert.deepEqual(band([['d1', 1], ['d2', 1]]).map((s) => [s.startDate, s.x, s.width]), [['d2', 0, 10]], '左の見えない足は切れ目')
assert.deepEqual(band([['d4', 3], ['d5', 3], ['d6', 3]]).map((s) => s.startDate), ['d4', 'd6'], 'チャートに無い日は前の色で埋めない')
assert.deepEqual(band([['d2', 3], ['d3', null], ['d4', 3]]).map((s) => s.startDate), ['d2', 'd4'], '未判定は切れ目')
assert.deepEqual(band([['d2', 3], ['d4', 3]]).map((s) => s.startDate), ['d2', 'd4'], 'チャートに足があるのにステージの行が無い日も切れ目')
assert.deepEqual(band([['d6', 4], ['d7', 4], ['d8', 4]]).map((s) => [s.x, s.width]), [[40, 20]], '右の端（価格の目盛りの手前）で切る')
assert.deepEqual(band([['d2', 0], ['d3', 7]]), [])

// 画面の作り
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const panels = read('components/stock/StockChartStagePanels.tsx')
const bandSource = read('components/stock/DailyStageBand.tsx')
const client = read('app/stock/[ticker]/StockDetailClient.tsx')
// S4a からタブの帯・2年足・財務は components/stock/tabs/ の別のファイル（S4 計画 2-5）
const nav = read('components/stock/tabs/StockTabsNav.tsx')
const chartTab = read('components/stock/tabs/ChartTab.tsx')
const fundamentalTab = read('components/stock/tabs/FundamentalTab.tsx')
const tabSources = ['SmaTab', 'ChartTab', 'MlTab', 'SimilarTab', 'HoldersTab', 'EarningsTab', 'FundamentalTab', 'useStockTabData']
  .map((file) => read(`components/stock/tabs/${file}.ts${file.startsWith('use') ? '' : 'x'}`))
const chart = read('components/charts/CandlestickChart.tsx')
assert.equal((panels.match(/fetch\(`\/api\/history\//g) ?? []).length, 1, '/api/history は 1 回')
assert.equal((panels.match(/fetch\(`\/api\/stage-history\//g) ?? []).length, 1, '/api/stage-history は 1 回')
assert.match(panels, /period: '2y', meta: '1', calendar: '1'/, '1年の表示でも左端から 75日線を引ける長さ')
assert.match(panels, /if \(analysisDate\) historyParams\.set\('asOfDate', analysisDate\)/)
assert.match(panels, /STAGE_HISTORY_COUNT = MAX_STAGE_TIMELINE_DISPLAY_COUNTS\.daily/)
assert.match(panels, /stageParams\.set\('endDate', analysisDate\)/, '過去の日はその日まで')
assert.match(panels, /windowFull: entries\.length >= STAGE_HISTORY_COUNT/)
assert.equal((client.match(/useStockFirstScreenData\(/g) ?? []).length, 1)
// 読んだ値は銘柄・日付と一緒に持ち、今の銘柄・日付と同じときだけ返す（切り替えた直後に前の値を出さない。Codex 12/30）
assert.match(panels, /const key = `\$\{code\}\\n\$\{analysisDate \?\? ''\}`/)
assert.match(panels, /history: history\?\.key === key \? history\.value : null,\n\s+historyFailed: historyFailedKey === key,\n\s+stage: stage\?\.key === key \? stage\.value : STAGE_LOADING,/)
assert.match(panels, /setHistory\(\{ key, value \}\)/)
assert.match(panels, /const \{ signal \} = controller\n(?:\s+\/\/.*\n)?\s+setHistoryFailedKey\(null\)\n\s+setStage\(\(current\) => \(current\?\.value\.status === 'error' \? null : current\)\)/, '前の失敗の印は読み直す前に消す')
assert.doesNotMatch(panels, /setHistory\(null\)|setStage\(\{ status: 'loading' \}\)/, 'effect で空にする形に戻さない')
assert.match(panels, /useEffect\(\(\) => setLayout\(null\), \[history\]\)/, '日付を変えたら前のチャートの位置で帯を描かない')
assert.match(panels, /layout=\{history && history\.rows\.length > 0 \? layout : null\}/, '値動きが無い日は帯を描かない')
assert.match(chartTab, /target\?\.focus\(\{ preventScroll: true \}\)/, '「すべて見る」は読み上げの位置も変遷へ')
assert.match(chartTab, /<div id="stage-timeline" tabIndex=\{-1\}/)
for (const source of [client, ...tabSources]) {
  assert.doesNotMatch(source, /fetch\(`\/api\/(stage-history|history)\//, '画面は自分で読まない（前は概要のタブが count=1 で読んでいた）')
}
assert.doesNotMatch(read('components/stock/StockSummaryCard.tsx'), /fetch\(/, 'カードは渡された値だけ')
// 並び：携帯は結論 1 行 → チャート → 6ステージの残り。広い画面は横に並べて高さをそろえる
const order = ['data-stage-conclusion', '<ChartPanel', '<SixStagePanel'].map((marker) => panels.indexOf(marker))
assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), '携帯の並び')
assert.match(panels, /className="card flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2\.5 sm:hidden" data-stage-conclusion/)
assert.match(panels, /sm:flex-row sm:flex-wrap sm:items-stretch/)
assert.match(panels, /sm:flex-\[999_1_560px\]/)
assert.match(panels, /sm:flex-\[1_1_360px\]/)
assert.match(panels, /min-h-\[240px\] flex-1 sm:min-h-\[400px\]/, '携帯のチャートは 240 前後')
assert.match(panels, /<div className="flex items-end gap-3 max-sm:hidden" role="img"/, '大きな 6 桁は携帯では結論の 1 行に任せる')
const buttons = panels.split('<button').slice(1).map((part) => part.slice(0, part.indexOf('</button>')))
assert.equal(buttons.length, 3)
for (const button of buttons) assert.match(button, /className=\{?[`"]min-h-11 /, '押す所は携帯で 44px')
// チャート：今の CandlestickChart を使う。出来高・5/25/75日線・期間の切り替え
assert.match(panels, /<CandlestickChart[\s\S]*?compact[\s\S]*?initialVisiblePeriod=\{range\}[\s\S]*?analysisDate=\{analysisDate\}[\s\S]*?onTimeScaleLayoutChange=\{setLayout\}/)
assert.match(panels, /const MA_LINES = \[5, 25, 75\]/)
assert.match(panels, /movingAverageColor\(period, index\)/, '凡例の色は線と同じ')
for (const label of ['3か月', '6か月', '1年']) assert.match(panels, new RegExp(`label: '${label}'`))
assert.doesNotMatch(chart, /onTimeScaleLayoutChange = /, '既定は何もしない（米国株・ほかの画面は変わらない）')
assert.match(chart, /const notify = onTimeScaleLayoutChangeRef\.current\n\s+if \(!notify\) return/)
assert.match(chart, /if \(reportsLayout\) chart\.timeScale\(\)\.subscribeSizeChange/, '幅の購読も渡したときだけ')
assert.doesNotMatch(read('components/us/stock-detail/UsChartWorkspace.tsx'), /onTimeScaleLayoutChange/)
// 帯：色は lib/stage-colors.ts、呼び名は STAGE_LABELS
// 帯と凡例はチップの地（オーナー 12/31、案 D）
assert.match(bandSource, /fill=\{STAGE_CHIP_COLORS\[segment\.stage\]\?\.bg\}/)
assert.match(bandSource, /aria-label="ステージの帯（日足A）"/)
assert.match(panels, /<span className=\{LABEL\}>ステージの帯（日足A）<\/span>/, '凡例の字は見本と同じ')
// 記録なしは白い地に薄い斜線。ステージ 5 の灰色と見分ける（オーナー 12/31）。帯と凡例で同じ形
assert.match(panels, /className="stage-none [^"]*" \/>\n\s+斜線＝記録なし・未判定/, '帯の斜線の意味を凡例に')
assert.match(bandSource, /fill=\{`url\(#\$\{noneId\}\)`\}/, '帯の地は斜線')
assert.doesNotMatch(bandSource, /color-surface-subtle/, '記録なしを灰色にしない')
assert.match(panels, /background: STAGE_CHIP_COLORS\[stage\]\.bg/, '帯の凡例は帯と同じ色')
for (const source of [panels, bandSource]) {
  assert.doesNotMatch(source, /#[0-9a-fA-F]{6}\b/, '色を新しく作らない')
  assert.doesNotMatch(source, /上昇の終わり|下降の入口|上昇の入口|下降の終わり/, '見本の呼び名は使わない')
}
// 6ステージ：向きの名前は STAGE_DIRECTION_META、色は決まり 2.2 の赤・青（hex-stage の緑・黄土色は使わない。⑤の読み 12/30）
assert.match(panels, /STAGE_DIRECTION_META\[change\.direction\]\.title/)
assert.match(panels, /up: \{ background: 'var\(--color-price-up-bg\)', color: 'var\(--color-price-up-mid\)' \},\n\s+down: \{ background: 'var\(--color-price-down-bg\)', color: 'var\(--color-price-down-mid\)' \},/)
assert.match(panels, /style=\{TRANSITION_TONE_STYLE\[getStageTransitionTone\(change\.direction\)\]\}/)
assert.doesNotMatch(panels, /meta\.rgb|meta\.text/, '札の色に hex-stage の色を使わない')
// 値の無い桁は「—」（U+2014。マイナスの U+2212 にしない）と「未判定」、週・月の札は「（暫定）」（決まり 2.4・2.6）
assert.doesNotMatch(panels, /'\u2212'/, 'マイナスの記号で値なしを出さない')
assert.match(panels, /\{change\.from \?\? '—'\}→\{change\.to \?\? '—'\} \{undecided \? '未判定' : STAGE_DIRECTION_META\[change\.direction\]\.title\}/)
assert.match(panels, /\{change\.axis\.startsWith\('日'\) \? '' : '（暫定）'\}/)
assert.match(panels, /\{valid \? digit : '—'\}/)
assert.match(panels, /—＝未判定。黒枠＝変化した桁/)
assert.match(panels, /const recentCloses = rows\.slice\(-20\)\.map\(\(row\) => row\.close\)/)
// 読み直しの失敗では、同じ鍵の前の値も消す（A 成功 → B → A に戻って失敗で、古い A を黙って出さない。Codex 12/30 2 周目）
assert.match(panels, /setHistoryFailedKey\(key\)\s+setHistory\(\(current\) => \(current\?\.key === key \? null : current\)\)/)
// 大きな 6 桁の字の並びも、未判定は「—」（札・凡例と同じ）
assert.match(panels, /\{run\.code\.replaceAll\('-', '—'\)\}/)
assert.doesNotMatch(panels, />\{run\.code\}</)
assert.match(panels, /\{formatMovingAverage\(smaAt\(rows, period\), recentCloses\)\}/)
assert.doesNotMatch(panels, /border-\[var\(--color-border-default\)\] px-3 py-2\.5" data-stage-transition|border-t border-\[var\(--color-border-default\)\] pt-1/, '6ステージの欄の線は薄い色（見本）')
assert.match(panels, /週・月は形成途中の足を含む（暫定）/)
assert.match(panels, /黒枠＝変化した桁/)
assert.match(panels, /営業日\{run\.truncated \? '以上' : ''\} 継続中/)
// 「すべて見る」は 2年足を開いてステージの変遷へ（オーナー B2 12/30）
assert.match(client, /onShowAllStages=\{\(\) => \{\n\s+selectTab\('chart'\)\n\s+setTabFocus\('stage-timeline'\)/)
assert.match(chartTab, /<div id="stage-timeline"[^>]*>\n\s+<StageTimeline\n/, 'StageTimeline は消さずに印を付ける')
assert.match(chartTab, /if \(focus !== 'stage-timeline'\) return\n\s+const target = document\.getElementById\('stage-timeline'\)\n\s+target\?\.scrollIntoView\(\{ block: 'start' \}\)/)
assert.match(chartTab, /if \(stageSnapshot\.status !== 'loading'\) onFocused\(\)\n\s+\}, \[focus, onFocused, stageSnapshot\.status\]\)/, '変遷を読み終えるまで動かし直す')
// 開いたときはタブを横にだけ動かす（scrollIntoView の block: 'nearest' は携帯で開いたときにページを下げていた）。
// タブが変わったときだけ、今までどおり縦にも動かす（下の方のリンクから移っても新しいタブの頭が見える）
for (const source of [client, nav, fundamentalTab]) assert.doesNotMatch(source, /activeTabRef\.current\?\.scrollIntoView/)
// 開いたときの URL のハッシュ（#financial・#chart など、ほかの画面からのリンク）でも縦に動かさない
assert.equal(nav.match(/const activeTabRef = useActiveTabInView\(active, revealOnChange\)/g)?.length, 1, '個別銘柄のタブ')
assert.equal(fundamentalTab.match(/const activeTabRef = useActiveTabInView\(active, revealOnChange\)/g)?.length, 1, 'ファンダメンタルのタブ')
assert.match(fundamentalTab, /import \{ useActiveTabInView \} from '@\/components\/stock\/tabs\/StockTabsNav'/, '同じ関数を使う')
assert.match(nav, /if \(changed && revealOnChange\.current\) \{\n\s+tab\?\.scrollIntoView\(\{ behavior: 'auto', block: 'nearest', inline: 'center' \}\)\n\s+return\n\s+\}/)
assert.equal(client.match(/revealOnChange=\{revealTabRef\}/g)?.length, 1)
assert.equal(client.match(/revealOnChange: revealTabRef,/g)?.length, 1, '財務のタブへは ctx で渡す')
assert.match(fundamentalTab, /revealOnChange=\{ctx\.revealOnChange\}/)
// 縦に動かしてよくなるのは、タブを押した・画面の中でタブを選んだ・ハッシュが変わった（リンク・戻る進む）ときだけ。最初の readTab() では立てない
assert.match(client, /const selectTab = \(tab: StockTabId, subTab: FundamentalTab = 'summary'\) => \{\n\s+revealTabRef\.current = true/)
assert.match(client, /const selectFundamentalTab = \(tab: FundamentalTab\) => \{\n\s+revealTabRef\.current = true/)
assert.match(client, /const onHashChange = \(\) => \{\n\s+revealTabRef\.current = true\n\s+readTab\(\)\n\s+\}\n\s+window\.addEventListener\('hashchange', onHashChange\)/)
assert.equal(client.match(/revealTabRef\.current = true/g)?.length, 3)
assert.match(nav, /strip\.scrollTo\(\{ left: strip\.scrollLeft \+ offset - \(strip\.clientWidth - tab\.offsetWidth\) \/ 2, behavior: 'auto' \}\)/)
// 最初の画面はカードの下、固定の帯（タブ）の上
assert.ok(client.indexOf('<StockSummaryCard') < client.indexOf('<StockChartStagePanels') && client.indexOf('<StockChartStagePanels') < client.indexOf('<div className="stock-detail-sticky'))

console.log('stock-first-screen tests passed')
