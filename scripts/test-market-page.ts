// マーケットの画面（/market、計画 05 の M1）の試験。偽の値で欄を renderToStaticMarkup で描く（DB は開かない）。
// 偽物の出どころ: 数と日付は架空。6 本の線の形は lib/market-hero.ts の MarketHeroStageAxis、
// 上位 5 の行の形は lib/market-today.ts の MarketTodayMover のとおりに作った。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'
import { MarketPending } from '@/components/market/MarketSection'
import { MarketHero, MarketPendingLine, type MarketHeroData } from '@/components/market/MarketHero'
import { MarketStageBand } from '@/components/market/MarketStageAxes'
import { MarketTrend } from '@/components/market/MarketTrend'
import { marketTrendSeries, seriesRange, trendPath } from '@/lib/market-trend'
import { formatTurnoverRatio, MarketMovers } from '@/components/market/MarketMovers'
import { contrastRatio, isNeutralSpread, MarketSectors, SECTOR_FULL_POINTS, sectorCellRgb, sectorCellStyle, sectorTextRgb } from '@/components/market/MarketSectors'
import {
  countStagesByAxis, JP_MARKET_PENDING, MARKET_HERO_AXES, US_MARKET_PENDING, marketHeroAxisRows, marketIndexTile, sparklinePath, type MarketHeroStageAxis,
} from '@/lib/market-hero'
import { formatPoint, formatShare, marketHref, marketSectorsNote, parseMarketArea, parseMarketFloor, stageShares } from '@/lib/market-page'
import { marketMovers, turnoverRatio, type MarketTodayBody, type MarketTodayMover } from '@/lib/market-today'
import type { StageDistributionCounts } from '@/lib/server/stage-distribution'

const html = (element: ReactElement) => renderToStaticMarkup(element)

// URL と市場
assert.equal(marketHref('JP'), '/market')
assert.equal(marketHref('US'), '/market?area=us')
assert.deepEqual([undefined, 'us', ['us', 'jp'], 'US', 'jp'].map(parseMarketArea), ['JP', 'US', 'US', 'JP', 'JP'])

// 書き方: 割合は小数 1 桁、差は pt、符号は `−`、0 は符号なし、無いときは「—」
assert.deepEqual([0.1234, 0, null, Number.NaN].map(formatShare), ['12.3%', '0.0%', '—', '—'])
assert.deepEqual([0.0123, -0.0045, 0, -0.0004, null].map(formatPoint), ['+1.2pt', '−0.4pt', '0.0pt', '0.0pt', '—'])

// 割合の分母はステージが決まった銘柄（unknown・excluded は入れない）。決まった銘柄が 0 なら null
const counts = (date: string, stages: StageDistributionCounts['stages'], unknown = 50, excluded = 120): StageDistributionCounts =>
  ({ date, total: stages.reduce((sum, value) => sum + value, 0) + unknown, stages, unknown, excluded })
assert.deepEqual(stageShares(counts('2026-12-29', [300, 100, 100, 200, 200, 100])), { decided: 1000, up: 0.3, down: 0.2 })
assert.equal(stageShares(counts('2026-12-29', [0, 0, 0, 0, 0, 0])), null)
assert.equal(stageShares(null), null)

// 「今日の市場」の箱（M3）：6 本の線ごとの数、差と前週比。前週の値が無い線は前週比が「—」
// 線ごとに数える。決まらない線（null・7・小数）はその線だけ数えない
assert.deepEqual(countStagesByAxis([[1, 1, 1, 1, 1, 1], [4, 1, 2, 3, 4, 5], [null, null, null, null, null, null], [1, 7, 1.5, 1, 1, null]]).map((row) => row.slice(0, 4)),
  [[2, 0, 0, 1], [2, 0, 0, 0], [1, 1, 0, 0], [2, 0, 1, 0], [2, 0, 0, 1], [1, 0, 0, 0]])
const heroAxes: MarketHeroStageAxis[] = MARKET_HERO_AXES.map((axis, index) => ({
  axis, today: [300, 100, 100, 200, 200, 100], week: index === 5 ? null : [250, 100, 100, 250, 200, 100],
}))
const rows = marketHeroAxisRows(heroAxes)
assert.equal(rows.length, 6)
assert.equal(rows[0].label, '日足A')
assert.ok(Math.abs((rows[0].spread ?? 0) - 0.1) < 1e-9)
assert.ok(Math.abs((rows[0].spreadWeekChange ?? 0) - 0.1) < 1e-9) // 前の週は 0.25 − 0.25 = 0
assert.equal(rows[5].spreadWeekChange, null)

// 指数：点は日付の順に並べ、終値の無い点は外す。前日比は前の点と比べる。小さい線は 2 点から
const tile = marketIndexTile('0000', 'TOPIX', [{ date: '2026-12-29', close: 2750 }, { date: '2026-12-26', close: 2500 }, { date: '2026-12-25', close: null }])
assert.deepEqual(tile.last, { date: '2026-12-29', close: 2750 })
assert.ok(Math.abs((tile.changePercent ?? 0) - 10) < 1e-9)
assert.equal(marketIndexTile('0070', 'グロース250', []).last, null)
assert.equal(sparklinePath([1], 96, 26), null)
assert.equal(sparklinePath([1, 3, 2], 100, 20), 'M0.0,20.0 L50.0,0.0 L100.0,10.0')

const heroData: MarketHeroData = {
  date: '2026-12-29',
  indices: [tile, marketIndexTile('0070', 'グロース250', [{ date: '2026-12-26', close: 700 }])],
  breadth: { advances: 600, declines: 300, unchanged: 100 },
  highsLows: { newHighs: 48, newLows: 12 },
  stageAxes: heroAxes,
  weekDate: '2026-12-22',
  aboveMa: [{ label: '5 日線', today: 0.64, previousDay: 0.6, base: 0.51 }, { label: '25 日線', today: 0.58, previousDay: 0.59, base: 0.49 }],
  baseDate: '2026-11-27',
  universeNote: '数えた 1,000 銘柄',
}
const heroHtml = html(createElement(MarketHero, { data: heroData }))
// 比べられない所は「—」と理由（オーナー 1/1、Codex 前の営業日の直しの確かめ）
{
  const reason = '前の営業日（12/29（火））の値が無い'
  const noCompare = html(createElement(MarketHero, { data: { ...heroData, breadth: null, previousReason: reason, breadthReason: reason, weekDate: null, baseDate: null } }))
  assert.match(noCompare, /— 前の営業日（12\/29（火））の値が無い/)
  assert.match(noCompare, /右の前の日からの差は「—」：前の営業日（12\/29（火））の値が無い/)
  assert.match(noCompare, /縦の印は無い：21 営業日前の値が無い/)
  assert.match(noCompare, /前週の増減は「—」：5 営業日前の値が無い/)
  assert.match(noCompare, /前週の値は「—」：5 営業日前の値が無い/)
}
// 暦を渡すと、前の営業日の点とだけ比べる（12/29 火の前は 12/28 月。12/26 の点とは比べない）
const gapTile = marketIndexTile('0000', 'TOPIX', [{ date: '2026-12-29', close: 2750 }, { date: '2026-12-26', close: 2500 }], getPreviousJpTradingDate)
assert.equal(gapTile.changePercent, null)
assert.equal(gapTile.missingPreviousDate, '2026-12-28')
assert.match(html(createElement(MarketHero, { data: { ...heroData, indices: [gapTile] } })), /前日比は「—」：前の営業日（12\/28（月））の値が無い/)
assert.equal(marketIndexTile('0000', 'TOPIX', [{ date: '2026-12-28', close: 2750 }, { date: '2026-12-25', close: 2500 }], getPreviousJpTradingDate).changePercent?.toFixed(6), '10.000000')
assert.equal((heroHtml.match(/data-market-index=/g) ?? []).length, 2)
assert.match(heroHtml, /\+10\.00%/)
assert.match(heroHtml, /12\/26（土） の値/) // 株の日と違う指数は指数の日を書く
assert.match(heroHtml, /<path d="M/)
// 指数の箱は字を上ぞろえ、小さな線だけ真ん中（④ 1/2）
assert.match(heroHtml, /class="[^"]*items-start[^"]*"[^>]*data-market-index="0000"/)
assert.doesNotMatch(heroHtml, /class="[^"]*items-center[^"]*"[^>]*data-market-index=/)
// 1440 の ③ は行を箱いっぱいに広げ、説明は一番下（390 は詰めたまま）
assert.match(heroHtml, /data-market-hero="above-ma"[^>]*lg:flex-1|class="[^"]*lg:flex-1[^"]*" data-market-hero="above-ma"/)
assert.match(heroHtml, /lg:justify-evenly/)
// 業種の見出しは表に出る業種の数。無い日は「日足A」だけ（固定の 33 にしない）
assert.equal(marketSectorsNote(10), '10 業種、日足A')
assert.equal(marketSectorsNote(33), '33 業種、日足A')
assert.equal(marketSectorsNote(0), '日足A')
assert.doesNotMatch(readFileSync('app/market/page.tsx', 'utf8'), /note="33 業種/)
// 見出しの数は表に渡すのと同じ body.sectors から取る（Codex 直し 1〜3）
assert.match(readFileSync('app/market/page.tsx', 'utf8'), /note=\{marketSectorsNote\(body\?\.sectors\.length \?\? 0\)\}[\s\S]{0,80}<MarketSectors sectors=\{body\.sectors\}/)
assert.match(heroHtml, /data-market-fact="advances"[\s\S]*?60\.0%/)
assert.match(heroHtml, /data-market-fact="ma25"[\s\S]*?58\.0%[\s\S]*?−1\.0pt/)
assert.match(heroHtml, /48 \/ 12/)
assert.equal((heroHtml.match(/data-market-axis=/g) ?? []).length, 6)
assert.match(heroHtml, /日足Aの内訳/)
// 帯はチップの地の色（決まりの変数）で塗る。狭い所（15% 未満）は帯に書かず、下の表に割合を出す
assert.match(heroHtml, /var\(--color-stage-1-bg\)/)
assert.doesNotMatch(heroHtml, /#C24A42|#C62828/i)
assert.doesNotMatch(heroHtml, /2　10%/)
assert.match(heroHtml, /1　30%/)
assert.match(heroHtml, /data-market-hero="stage-table"[\s\S]*?上昇変化期①[\s\S]*?10\.0%/)
// 6 ステージの前週からの増減は赤青にしない（オーナー 1/1）
const stageTable = heroHtml.slice(heroHtml.indexOf('data-market-hero="stage-table"'), heroHtml.indexOf('data-market-hero="axis-spread"'))
assert.match(stageTable, /−5\.0pt/)
assert.doesNotMatch(stageTable, /price-up|price-down/)
// 「強い・弱い」の言葉は出さない
assert.doesNotMatch(heroHtml, /強い|弱い/)
// 比べる値が無い時は「—」
const heroEmpty = html(createElement(MarketHero, { data: { ...heroData, indices: [], breadth: null, highsLows: null, stageAxes: null, aboveMa: null } }))
assert.match(heroEmpty, /前の日の値が無い/)
assert.match(heroEmpty, /ステージが決まった銘柄が無い/)
assert.doesNotMatch(heroEmpty, /data-market-index=/)
// 値が無い「—」にも、わけを出す（④ 1/2：52 週・25 日線・線の行・指数）
assert.match(heroEmpty, /data-market-fact="highs-lows"[\s\S]*?前の 52 週の取引が 200 日以上ある銘柄が無い/)
assert.doesNotMatch(heroHtml, /前の 52 週の取引が 200 日以上ある銘柄が無い/)
{
  const lineGap = html(createElement(MarketHero, { data: { ...heroData, aboveMa: [{ label: '5 日線', today: 0.64, previousDay: 0.6, base: 0.51 }, { label: '25 日線', today: null, previousDay: null, base: null }] } }))
  assert.match(lineGap, /data-market-fact="ma25"[\s\S]*?その日の 25 日線の値が無い/)
  assert.match(lineGap, /「—」の線は、その日の値が無い/)
  assert.doesNotMatch(heroHtml, /「—」の線は|その日の 25 日線の値が無い/)
  const prevGap = html(createElement(MarketHero, { data: { ...heroData, aboveMa: [{ label: '5 日線', today: 0.64, previousDay: 0.6, base: 0.51 }, { label: '25 日線', today: 0.58, previousDay: null, base: 0.49 }] } }))
  assert.match(prevGap, /data-market-fact="ma25"[\s\S]*?前の日の 25 日線の値が無い/)
  assert.match(prevGap, /右だけ「—」の線は、前の日のその線の値が無い/)
  assert.doesNotMatch(heroHtml, /右だけ「—」の線は|前の日の 25 日線の値が無い/)
  const noIndex = html(createElement(MarketHero, { data: { ...heroData, indices: [marketIndexTile('0070', 'グロース250', [])] } }))
  const tileHtml = noIndex.slice(noIndex.indexOf('data-market-index='), noIndex.indexOf('data-market-fact='))
  assert.equal((tileHtml.match(/—/g) ?? []).length, 1)
  assert.match(tileHtml, /まだ値が無い/)
}
// 帯の全部が 0 なら描かない
assert.equal(html(createElement(MarketStageBand, { stages: [0, 0, 0, 0, 0, 0], label: '日足A' })), '')

// 準備中は 1 行にまとめる。日経平均だけが指数の準備中（TOPIX・グロース250 は出す。オーナー 1/1）
const pendingLine = html(createElement(MarketPendingLine, { items: JP_MARKET_PENDING }))
assert.match(pendingLine, /準備中 2 件/) // 業種の表は M6 で出した
assert.doesNotMatch(pendingLine, /業種/)
assert.match(pendingLine, /<details/)
assert.doesNotMatch(pendingLine, /TOPIX|グロース/)
assert.equal(html(createElement(MarketPendingLine, { items: [] })), '')
for (const item of JP_MARKET_PENDING) assert.doesNotMatch(item.reason, /PR|承認|API/)

// 「—」と理由の 1 行。画面の字に開発の言葉（PR・承認）を出さない
const pendingHtml = html(createElement(MarketPending, { label: '今日の市場', reason: 'その日の値がまだ無い' }))
assert.match(pendingHtml, /今日の市場/)
assert.match(pendingHtml, /—/)
// 米国株：業種と推移の図だけが準備中（線より上の割合と 6 本の線は箱に出す。オーナー 1/1）
const usPending = html(createElement(MarketPendingLine, { items: US_MARKET_PENDING }))
assert.match(usPending, /準備中 2 件/)
assert.doesNotMatch(usPending, /線より上|6 本/)
for (const item of US_MARKET_PENDING) assert.doesNotMatch(item.reason, /PR|承認|API/)
// 箱の下に「売買のサインではない」の 1 行（指数と中身のずれは観測として出すだけ）
assert.match(heroHtml, /売買のサインではない/)

// 上位 5（M5）：下限は 20 営業日の平均の売買代金。6 ステージ・売買代金・20 日平均比を付ける。米国株はリンク先が /us/stock
const mover = (ticker: string, changePercent: number, avgTurnover: number | null, turnover: number | null = avgTurnover): MarketTodayMover =>
  ({ ticker, name: `Company ${ticker} with a very long name that must stay on one line`, changePercent, code: '111111', turnover, avgTurnover })
const pool = [
  mover('AAA', 12, 6e7, 1.2e8), mover('BBB', 11, 4e7), mover('CCC', 10, 5e7), mover('DDD', 9, null), mover('EEE', 0, 9e9),
  mover('FFF', 8, 9e9), mover('GGG', 7, 9e9), mover('HHH', 6, 9e9), mover('III', 5, 9e9), mover('ZZZ', -9.5, 5e7), mover('YYY', -9.5, 5e7),
]
const chosen = marketMovers(pool, 5e7)
assert.deepEqual(chosen.up.map((row) => row.ticker), ['AAA', 'CCC', 'FFF', 'GGG', 'HHH']) // BBB は下限より下、DDD は平均が無い、EEE は変わらず
assert.deepEqual(chosen.down.map((row) => row.ticker), ['YYY', 'ZZZ']) // 同じ率は銘柄コードの順
assert.equal(chosen.eligible, 9)
assert.equal(turnoverRatio({ turnover: 1.2e8, avgTurnover: 6e7 }), 2)
assert.equal(turnoverRatio({ turnover: 1, avgTurnover: 0 }), null)
assert.equal(formatTurnoverRatio(1.84), '1.8 倍')
// ?floor= は既定（10 億円・$50M）と違うときだけ。読めない値は既定
assert.equal(parseMarketFloor('JP', undefined).min, 1e9)
assert.equal(parseMarketFloor('US', 'abc').min, 5e7)
assert.equal(parseMarketFloor('JP', '500000000').min, 5e8)
assert.equal(marketHref('JP', 1e9), '/market')
assert.equal(marketHref('US', 1e7), '/market?area=us&floor=10000000')
const usBody = { previousDate: '2026-12-28', missingPreviousDate: null, date: '2026-12-29', moverPool: pool, breadth: { advances: 5, declines: 4, unchanged: 0, unobserved: 0 } } as unknown as MarketTodayBody
const moversHtml = html(createElement(MarketMovers, { body: usBody, area: 'US', floor: parseMarketFloor('US', undefined) }))
assert.equal((moversHtml.match(/data-market-mover=/g) ?? []).length, 7)
assert.match(moversHtml, /\/us\/stock\/ZZZ/)
assert.match(moversHtml, /下限を満たす 9 銘柄から/)
assert.match(moversHtml, /20 日平均比 2\.0 倍/)
assert.match(moversHtml, /売買代金 \$120\.0M/)
assert.match(moversHtml, /aria-current="true"[^>]*>\$50M〜/)
assert.match(moversHtml, /href="\/market\?area=us&amp;floor=10000000#market-movers"/)
assert.match(moversHtml, /truncate whitespace-nowrap/) // 長い名前は 1 行
const jpMoversHtml = html(createElement(MarketMovers, { body: usBody, area: 'JP', floor: parseMarketFloor('JP', undefined) }))
assert.match(jpMoversHtml, /href="\/stock\/FFF"/) // 日本株はリンク先が /stock
assert.match(jpMoversHtml, /下限を満たす 5 銘柄から/) // 10 億円以上は平均 9e9 の EEE〜III の 5 つ（EEE は変わらずで上位には入らない）
assert.match(html(createElement(MarketMovers, { body: { ...usBody, previousDate: null }, area: 'US', floor: parseMarketFloor('US', undefined) })), /前の日の値が無い/)
// 前の営業日の行はあるが終値が 1 つも比べられない：「0 銘柄から」でなく理由
assert.match(html(createElement(MarketMovers, { body: { ...usBody, breadth: { advances: 0, declines: 0, unchanged: 0, unobserved: 5 }, moverPool: [] }, area: 'US', floor: parseMarketFloor('US', undefined) })), /と比べられる終値が無い/)
assert.match(html(createElement(MarketMovers, { body: { ...usBody, previousDate: null, missingPreviousDate: '2026-12-30' }, area: 'US', floor: parseMarketFloor('US', undefined) })), /前の営業日（12\/30（水））の値が無い/)
assert.match(html(createElement(MarketMovers, { body: { ...usBody, moverPool: [] }, area: 'US', floor: parseMarketFloor('US', undefined) })), /下限を満たして値上がりした銘柄が無い/)

// 業種の6ステージ（M6）：上昇（1）−下降（4）、差の大きい順。±0 と値の無い業種は中立の色（薄い赤にしない。オーナー 1/1）
{
  const sectorRows = [
    ...Array.from({ length: 6 }, (_, index) => ({ code: `10${index}`, name: `業種${index}`, decided: 10, spread: 0.3 - index * 0.1 })),
    { code: '200', name: 'とても長い名前の業種（1 行に収める）', decided: 0, spread: null },
  ]
  assert.equal(isNeutralSpread(0.0004), true)
  assert.equal(isNeutralSpread(null), true)
  assert.deepEqual(sectorCellStyle(0), { background: 'var(--color-surface-subtle)', color: 'var(--color-text-secondary)' })
  // 濃さの目盛りは固定の ±60pt（④ 1/2）。+18 と +79、−20 と −80 は違う濃さ、60pt から上は同じ一番濃い色
  assert.equal(SECTOR_FULL_POINTS, 60)
  assert.notEqual(sectorCellStyle(0.18).background, sectorCellStyle(0.79).background)
  assert.notEqual(sectorCellStyle(-0.2).background, sectorCellStyle(-0.8).background)
  assert.equal(sectorCellStyle(0.79).background, 'rgb(194,74,66)')
  assert.equal(sectorCellStyle(-0.8).background, 'rgb(47,109,176)')
  assert.equal(sectorCellStyle(0.6).background, sectorCellStyle(0.79).background)
  assert.ok(sectorCellRgb(0.18)[1] > sectorCellRgb(0.4)[1] && sectorCellRgb(0.4)[1] > sectorCellRgb(0.6)[1], '差が大きいほど濃い')
  // 式そのものは、よく知られた値と比べる（白と黒は 21:1、#767676 と白は 4.54:1。Codex 1/2）
  assert.equal(contrastRatio([255, 255, 255], [0, 0, 0]).toFixed(2), '21.00')
  assert.equal(contrastRatio([118, 118, 118], [255, 255, 255]).toFixed(2), '4.54')
  // 字の色は、0.1pt きざみのどの濃さでも 4.5:1 以上（白地の上のチップ。赤・青とも）
  for (let tenth = 1; tenth <= 1000; tenth += 1) {
    for (const sign of [1, -1]) {
      const background = sectorCellRgb((sign * tenth) / 1000)
      const ratio = contrastRatio(sectorTextRgb(background), background)
      assert.ok(ratio >= 4.5, `${sign * tenth / 10}pt の字のコントラスト ${ratio.toFixed(2)}`)
    }
  }
  assert.equal(sectorCellStyle(0.05).color, 'rgb(28,36,48)')
  assert.equal(sectorCellStyle(-0.8).color, 'rgb(255,255,255)')
  assert.ok(contrastRatio([74, 85, 101], [246, 248, 250]) >= 4.5, '±0 の中立の字（text-secondary と surface-subtle）')
  const sectorsHtml = html(createElement(MarketSectors, { sectors: sectorRows }))
  assert.equal((sectorsHtml.match(/data-market-sector-heat/g) ?? []).length, 1)
  assert.match(sectorsHtml, /7 業種を全部見る/)
  assert.match(sectorsHtml, /\+30\.0pt/)
  assert.match(sectorsHtml, /−20\.0pt/)
  // ±0 の業種は中立の色
  assert.match(sectorsHtml, /background:var\(--color-surface-subtle\)[^"]*"[^>]*title="業種3 0\.0pt/)
  assert.match(html(createElement(MarketSectors, { sectors: [] })), /業種の分かる銘柄が無い/)
  // 390 の上・下：重ならない、値の無い業種は下に入らない（6 つの値のある業種 → 上 5・下 1）
  const mobile = sectorsHtml.slice(sectorsHtml.indexOf('lg:hidden'), sectorsHtml.indexOf('<details'))
  assert.equal((mobile.match(/data-market-sector="/g) ?? []).length, 6)
  assert.doesNotMatch(mobile, /data-market-sector="200"/)
  assert.equal((mobile.match(/data-market-sector="105"/g) ?? []).length, 1)
}

// 推移の図（T3）：騰落ラインは比べられない日を足さずに線を切る。線は null で切れる。「強い・弱い」を書かない
{
  const base = { above_25: 1, counted_25: 2, above_75: 0, counted_75: 0, above_150: 2, counted_150: 2, s1_da: 3, s4_da: 1, decided_da: 4, s1_wa: 0, s4_wa: 0, decided_wa: 0, s1_ma: 1, s4_ma: 1, decided_ma: 2 }
  const series = marketTrendSeries([
    { ...base, date: '2026-12-29', advances: 3, declines: 1 },
    { ...base, date: '2026-12-25', advances: null, declines: null },
    { ...base, date: '2026-12-28', advances: 1, declines: 4 },
  ], new Map([['2026-12-28', 2000]]))
  assert.deepEqual(series.dates, ['2026-12-25', '2026-12-28', '2026-12-29'])
  assert.deepEqual(series.adLine, [null, -3, -1])
  assert.deepEqual(series.above[75], [null, null, null]) // 分母 0
  assert.deepEqual(series.spread.da, [0.5, 0.5, 0.5])
  assert.deepEqual(series.spread.wa, [null, null, null])
  assert.deepEqual(series.index, [null, 2000, null])
  assert.equal(trendPath([1, null, 3, 4], 30, 10, { min: 0, max: 4 }), 'M0.0,7.5 M20.0,2.5 L30.0,0.0')
  assert.equal(trendPath([null, null], 30, 10, { min: 0, max: 1 }), null)
  assert.deepEqual(seriesRange([null, 2], [5, null]), { min: 2, max: 5 })
  const trendHtml = html(createElement(MarketTrend, { series, indexLabel: 'TOPIX' }))
  for (const name of ['above-ma', 'ad-line', 'stage-spread']) assert.match(trendHtml, new RegExp(`data-market-trend="${name}"`))
  assert.match(trendHtml, /前の営業日と比べられない 1 日は足さず、線を切った/)
  assert.match(trendHtml, /点線の灰色：TOPIX（形だけ）/)
  assert.match(trendHtml, /−1/)
  assert.doesNotMatch(trendHtml, /強い|弱い/)
  assert.match(trendHtml, /2026\/12\/25|12\/25/)
  // 最後の日が欠けていれば、右の数は前の日の値でなく「—」
  const gapLast = marketTrendSeries([
    { ...base, date: '2026-12-28', advances: 1, declines: 4 },
    { ...base, date: '2026-12-29', advances: null, declines: null },
  ], new Map())
  assert.match(html(createElement(MarketTrend, { series: gapLast, indexLabel: 'TOPIX' })), /累計<\/span><b[^>]*>—<\/b>/)
}

// /market はスクリーナー（作り直しのある API）を呼ばない（オーナー 1/1）
for (const file of ['app/market/page.tsx', 'components/market/MarketSection.tsx', 'components/market/MarketStageAxes.tsx', 'components/market/MarketMovers.tsx', 'components/market/MarketSectors.tsx', 'components/market/MarketTrend.tsx', 'lib/market-trend.ts', 'lib/server/market-trend.ts', 'components/market/MarketJpToday.tsx', 'components/market/MarketHero.tsx', 'lib/market-hero.ts', 'lib/server/market-indices.ts', 'lib/server/market-us-today.ts', 'lib/market-today.ts', 'lib/server/market-today.ts', 'app/api/market/today/route.ts']) {
  assert.doesNotMatch(readFileSync(file, 'utf8'), /api\/screener/, file)
}
console.log('test-market-page: ok')
