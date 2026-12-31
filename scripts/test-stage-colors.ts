// 色の決まり（design-rules 12/26）と、globals.css・lib/stage-colors.ts の値がそろっているかを見る。
// 数字チップと薄い色の上の字は、読める濃さ（コントラスト 4.5 以上）であること。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { STAGE_BG_COLORS, STAGE_BORDER_COLORS, STAGE_CHIP_COLORS, STAGE_INK, TRANSITION_DIRECTION_COLORS } from '../lib/stage-colors'

const css = fs.readFileSync('app/globals.css', 'utf8')
const token = (name: string) => {
  const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))
  assert.ok(match, `globals.css に --${name} がない`)
  return match[1].toLowerCase()
}

// チップ・帯・凡例は案 D、線・枠は案 E（オーナー 12/31、⑤の 06-look-colors-for-3.md）
const CHIP: Record<number, [string, string]> = {
  1: ['#c24a42', '#ffffff'], 2: ['#f4d3a6', '#5a3410'], 3: ['#aecbea', '#0d2f66'],
  4: ['#2f6db0', '#ffffff'], 5: ['#cdd4dd', '#2b3542'], 6: ['#f2b0b4', '#5c1010'],
}
const LINE: Record<number, string> = { 1: '#c24a42', 2: '#a98521', 3: '#4e92b4', 4: '#2f6db0', 5: '#707070', 6: '#be6390' }
// ごく薄い地（STAGE_BG_COLORS）と STAGE_INK は変えない。前の濃い色から作った値のまま
const STRONG: Record<number, [number, number, number]> = {
  1: [198, 40, 40], 2: [214, 120, 30], 3: [60, 130, 205], 4: [21, 101, 192], 5: [96, 112, 134], 6: [214, 80, 100],
}
const hex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`
const rgbOf = (value: string) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16))
const luminance = (value: string) => {
  const [r, g, b] = rgbOf(value).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

assert.equal(token('color-price-up'), '#c62828')
assert.equal(token('color-price-down'), '#1565c0')

for (const stage of [1, 2, 3, 4, 5, 6]) {
  const [chipBg, chipText] = CHIP[stage]
  assert.equal(token(`color-stage-${stage}-bg`), chipBg, `チップの地 ${stage}`)
  assert.equal(token(`color-stage-${stage}-text`), chipText, `チップの字 ${stage}`)
  assert.ok(contrast(chipBg, chipText) >= 4.5, `チップ ${stage} の字が薄い`)

  assert.deepEqual([STAGE_CHIP_COLORS[stage].bg.toLowerCase(), STAGE_CHIP_COLORS[stage].text.toLowerCase()], [chipBg, chipText], `STAGE_CHIP_COLORS ${stage}`)
  assert.equal(token(`stage-${stage}`), LINE[stage], `--stage-${stage}`)
  // 後ろに透明度の 2 桁を足す所があるので #RRGGBB のまま
  for (const map of [STAGE_BORDER_COLORS, STAGE_BG_COLORS, STAGE_INK]) assert.match(map[stage], /^#[0-9A-F]{6}$/)
  assert.equal(STAGE_BORDER_COLORS[stage].toLowerCase(), LINE[stage])
  assert.ok(contrast(LINE[stage], '#ffffff') >= 3, `線 ${stage} が白の上で薄い`)
  // 薄い色 = 濃い色を白に 16% 重ねた色
  assert.equal(STAGE_BG_COLORS[stage].toLowerCase(), hex(STRONG[stage].map((v) => 255 - 0.16 * (255 - v))))
  // 薄い色の上の字 = 1・4 は濃い色を 0.89 倍、ほかはチップの字
  assert.equal(STAGE_INK[stage].toLowerCase(), stage === 1 || stage === 4 ? hex(STRONG[stage].map((v) => v * 0.89)) : chipText)
  assert.ok(contrast(STAGE_BG_COLORS[stage], STAGE_INK[stage]) >= 4.5, `薄い色の上の字 ${stage} が薄い`)
}

// 画面は色を lib/stage-colors.ts から読む。lib/hex-stage.ts の古い色の表 2 つは ③ T4 で消した（もう置かない）
assert.doesNotMatch(fs.readFileSync('lib/hex-stage.ts', 'utf8'), /STAGE_(BG|BORDER)_COLORS/)
const importers = execFileSync('git', ['grep', '-l', '-E', "STAGE_(BG_COLORS|BORDER_COLORS|INK)", '--', 'app', 'components'], { encoding: 'utf8' }).trim().split('\n')
assert.ok(importers.length >= 10)
for (const file of importers) {
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /import \{[^}]*STAGE_(BG_COLORS|BORDER_COLORS|INK)[^}]*\} from '@\/lib\/hex-stage'/, file)
}
// 画面ごとの色の写しを残さない（lib/stage-colors.ts の 1 か所から読む）
for (const file of ['components/hex/stage-screener/ResultCells.tsx', 'components/hex/stage-screener/StageMatrixPanel.tsx', 'components/hex/SixStageCircleMock.tsx']) {
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /const STAGE_(INK|FILL)\b/, file)
}

// ステージの色のカード・マスの中の数（件数・割合・先週比・前日差・市場差）は黒い字。色は地と「Stage N」の見出しだけ（12/28 オーナー）
const circle = fs.readFileSync('components/hex/SixStageCircleMock.tsx', 'utf8')
assert.match(circle, /background: STAGE_BG_COLORS\[r\.stage\],\n\s+color: 'var\(--color-text-primary\)',/)
assert.match(circle, /color: STAGE_INK\[r\.stage\] \}\}>Stage \{r\.stage\}</)
assert.equal((circle.match(/STAGE_INK\[/g) ?? []).length, 1, '数の字にステージの色を使わない')
// 業種のステージ構成のマス（前日差・市場差）。マスの始まりから閉じるまでに、上昇・下落の色の関数を使わない
for (const [file, close, numbers] of [['components/sectors/SectorStructureBoard.tsx', '</button>', 3], ['components/hex/HexSectorSelector.tsx', '</div>', 4]] as const) {
  const tiles = fs.readFileSync(file, 'utf8').split(/backgroundColor: stageBackground\(stage, share\) \}\}\n?\s*>/).slice(1).map((part) => part.split(close)[0])
  assert.equal(tiles.length, 1, file)
  assert.doesNotMatch(tiles[0], /(changeTone|tone)\(/, `${file} のマスの数に上昇・下落の色を使わない`)
  assert.equal(tiles[0].match(/text-\[var\(--color-text-(primary|secondary)\)\]/g)?.length, numbers, file)
}

// 薄い色の地の上の字は STAGE_INK（Codex #201 R1。濃い色の字は 4.5 に届かない段がある）
for (const file of ['components/hex/TransitionMatrixMock.tsx', 'components/hex/HexStageMapView.tsx']) {
  const source = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(source, /background: STAGE_BG_COLORS\[(stage|s)\],\n(\s+[a-zA-Z]+: [^\n]+,\n)*?\s+color: STAGE_BORDER_COLORS\[/, `${file}: 薄い色の地に濃い色の字`)
}
assert.doesNotMatch(fs.readFileSync('components/hex/TransitionMatrixMock.tsx', 'utf8'), /opacity-80">\{STAGE_LABELS/, '見出しの名前に透明度をかけない（1・4 は 4.5 を割る）')
// 上昇・下落の線・帯・字は決まりの色（Codex #201 R1。古い #dc2626・#2563eb・#d90000・#005bac の rgba や変数が残っていた）
const scenario = fs.readFileSync('components/stock/ScenarioProjectionChart.tsx', 'utf8')
assert.match(scenario, /color: `rgba\(198, 40, 40, \$\{opacity\}\)`/)
assert.match(scenario, /color: `rgba\(21, 101, 192, \$\{opacity\}\)`/)
assert.doesNotMatch(scenario, /rgba\((220, 38, 38|37, 99, 235), (\$\{opacity\}|0\.7)\)/, 'シナリオの線と寄与の帯')
// 4 位以下の札：枠は順位で薄く、字と順位の印は 1〜3 位と同じ濃さ（12/30 オーナー: 字と印だけ濃く）
assert.match(scenario, /const ink = scenarioTone\(scenario\.direction, 1\)\.color\n[^\n]*\n\s+<li[\s\S]{0,80}style=\{\{ \.\.\.scenarioRailItemStyle, borderColor: tone\.color, color: ink \}\}/)
assert.match(scenario, /<span style=\{\{ \.\.\.endpointLabelNumberStyle, background: ink \}\}>#\{scenario\.probabilityRank\}<\/span>/)
assert.match(scenario, /const opacity = rank <= 3 \? 1 : rank <= 5 \? 0\.74 : 0\.55/, '線の濃さは今のまま')
for (const file of ['components/stock/HistoricalAnalysisModeBar.tsx', 'components/ai/HistoricalPatternSearchPanel.tsx', 'components/hex/HexStageMapView.tsx']) {
  const source = fs.readFileSync(file, 'utf8')
  assert.match(source, /--color-price-up\)[^\n]*--color-price-down\)/, file)
  assert.doesNotMatch(source, /(>= 0|=== 'up') \? '[^']*--color-market-red/, `${file}: 騰落の色に古い変数`)
}

// 印の色（T0b、#203。12/30 オーナー: Q-a・Q-b・Q-c は A）
// 米国株の「買い指値下書き」の「作成可」は、日本株の買いと同じ赤
assert.match(fs.readFileSync('app/us/trade/workbench/page.tsx', 'utf8'), /draft\.valid \? 'border-red-300 text-red-700' : 'border-slate-300 text-slate-600'/)
assert.match(fs.readFileSync('app/trade/workbench/page.tsx', 'utf8'), /isShort \? 'border-blue-300 bg-white text-blue-700' : 'border-red-300 bg-white text-red-700'/)
// 「好転候補」は日米のスクリーナーと同じティール。「強気優勢」の赤は変えない
const TEAL = "if (label === '好転候補') return 'border-[rgba(20,184,166,0.3)] bg-[rgba(20,184,166,0.07)] text-[#0f766e]'"
for (const file of ['app/themes/[themeId]/page.tsx', 'components/dashboard/KabutanMaterialNews.tsx', 'components/us/UsScreenerClient.tsx']) {
  const source = fs.readFileSync(file, 'utf8')
  assert.ok(source.includes(TEAL), `${file}: 好転候補はティール`)
  assert.match(source, /if \(label === '強気優勢'\) return '[^']*(price-up|text-red-700)/, `${file}: 強気優勢は赤のまま`)
}
assert.match(fs.readFileSync('components/screener/JpScreenerClient.tsx', 'utf8'), /case '好転候補':\n\s+return \{\n\s+color: '#0f766e',\n\s+border: 'rgba\(20, 184, 166, 0\.3\)',\n\s+background: 'rgba\(20, 184, 166, 0\.07\)',/)
// 業種の「条件一致の理由」は向きを持たない中立の色（紺の字・薄い灰の地）
const reasons = fs.readFileSync('components/hex/HexSectorSelector.tsx', 'utf8').match(/candidate\.reasons\.slice\(0, 3\)\.map\(\(reason\) => <span key=\{reason\} className="[^"]*"/g) ?? []
assert.equal(reasons.length, 2)
for (const reason of reasons) assert.match(reason, /bg-\[var\(--color-surface-subtle\)\] px-1\.5 py-1 text-\[9px\] font-bold text-\[var\(--color-brand-900\)\]"$/)

// 決まりにそろえる（⑤-34、12/30 オーナー）
// ⑤-31 シナリオは過去の値動きから作る数を出すので、決まり 3 の文を方向の帯の上に 1 つ置く
assert.match(scenario, /import \{ HistoricalPriceNote \} from '@\/components\/ui\/HistoricalPriceNote'/)
assert.equal(scenario.match(/<HistoricalPriceNote market=\{market\} \/>/g)?.length, 1)
// S4d：日本株の新しい画面では方向の帯を出さない（showSummaryPanels）。決まり 3 の文はどちらでもチャートの上に残す
assert.match(scenario, /<div style=\{loadedStackStyle\}>\n\s+<HistoricalPriceNote market=\{market\} \/>\n\s+\{showSummaryPanels && <DirectionSummaryPanel data=\{data\} \/>\}/)
// A2 横ばいは決まりの灰色系（帯と凡例 #64748b、箱の見出し #334155）。「見直し」の線と「再計算」の注の橙は横ばいでないので見ない
const part = (start: string, end: string) => {
  const from = scenario.indexOf(start)
  assert.ok(from >= 0, start)
  return scenario.slice(from, scenario.indexOf(end, from))
}
for (const [start, end] of [['function scenarioTone(', '\n}\n'], ['function summaryTone(', '\n}\n'], ['<div style={legendStyle}>', '</div>'], ['function DirectionSummaryPanel(', '\n}\n']]) {
  assert.doesNotMatch(part(start, end), /#b45309|#f59e0b|245, 158, 11/i, `${start} の横ばいに橙`)
}
assert.match(scenario, /return \{ color: `rgba\(107, 114, 128, \$\{opacity\}\)`, bg: 'rgba\(100, 116, 139, 0\.06\)', border: 'rgba\(100, 116, 139, 0\.24\)' \}/)
assert.match(scenario, /if \(direction === 'range'\) return \{ color: '#334155', bg: 'var\(--surface-muted\)', border: 'var\(--border-subtle\)' \}/)
assert.match(scenario, /\{ key: 'range', label: '横ばい', value: summary\.totals\.range, color: '#64748b' \}/)
assert.match(scenario, /background: '#64748b' \}\} \/>横ばい</)
// A3 凡例の色の印は幅と高さのある四角（前は <i> に背景だけで、画面に出ていなかった）
const legendMarks = part('<div style={legendStyle}>', '</div>').match(/<i style=\{\{[^}]*\}\} \/>/g) ?? []
assert.equal(legendMarks.length, 4)
for (const mark of legendMarks) assert.match(mark, /^<i style=\{\{ \.\.\.legendMarkStyle, background: '#[0-9a-f]{6}' \}\} \/>$/)
assert.match(scenario, /const legendMarkStyle: CSSProperties = \{\n\s+display: 'inline-block',\n\s+width: 10,\n\s+height: 10,/)

// ⑤-33 A4 遷移の向きは 改善＝赤・悪化＝青（12/30 オーナー）。lib/hex-stage.ts の緑・橙は画面で使わない（定期処理も読むので値は変えない）
const transitions = fs.readFileSync('components/hex/TransitionMatrixMock.tsx', 'utf8')
assert.doesNotMatch(transitions, /STAGE_DIRECTION_META\.(improve|deteriorate|jump_improve|jump_deteriorate)\.(rgb|text)/)
assert.equal(transitions.match(/^    (rgb|text): TRANSITION_DIRECTION_COLORS\.(\w+)\.\1,$/gm)?.length, 8)
assert.equal(token('color-price-up-strong'), '#790000')
assert.equal(token('color-price-down-strong'), '#00336e')
const rgbList = (rgb: number[]) => rgb.join(', ')
assert.deepEqual(TRANSITION_DIRECTION_COLORS, {
  improve: { rgb: rgbList(STRONG[1]), text: 'var(--color-price-up-mid)' },
  jump_improve: { rgb: rgbList(rgbOf(token('color-price-up-strong'))), text: 'var(--color-price-up-mid)' },
  deteriorate: { rgb: rgbList(STRONG[4]), text: 'var(--color-price-down-mid)' },
  jump_deteriorate: { rgb: rgbList(rgbOf(token('color-price-down-strong'))), text: 'var(--color-price-down-mid)' },
})
// 表のマス：一番濃いマス（地の濃さ 0.50）でも、件数と割合の字（濃い字）と地の差が 4.5 以上（12/30 Codex）
assert.match(transitions, /const alpha = n > 0 \? 0\.08 \+ intensity \* 0\.42 : 0/)
assert.match(transitions, /\n\s+color: 'var\(--color-text-primary\)',\n\s+\}\}\n\s+title=\{`\$\{from\}→\$\{to\}/)
assert.match(transitions, /<span className="mt-1 text-\[10px\]">\{formatPct\(n, total\)\}<\/span>/)
const overWhite = (rgb: string, alpha: number) => `#${rgb.split(', ').map((v) => Math.round(255 - alpha * (255 - Number(v))).toString(16).padStart(2, '0')).join('')}`
for (const [name, { rgb }] of Object.entries(TRANSITION_DIRECTION_COLORS)) {
  assert.ok(contrast(overWhite(rgb, 0.5), token('color-text-primary')) >= 4.5, `遷移の表の一番濃いマスの字 ${name}`)
}
const axisChips = fs.readFileSync('components/hex/StageTransitionAxisChips.tsx', 'utf8')
assert.doesNotMatch(axisChips, /22, 163, 74|#166534|#f0fdf4|37, 99, 235|#1d4ed8/)
assert.match(axisChips, /improving: \{ background: 'var\(--color-price-up-bg\)', border: 'rgba\(198, 40, 40, 0\.35\)', color: 'var\(--color-price-up-mid\)'/)
assert.match(axisChips, /deteriorating: \{ background: 'var\(--color-price-down-bg\)', border: 'rgba\(21, 101, 192, 0\.35\)', color: 'var\(--color-price-down-mid\)'/)
for (const side of ['up', 'down']) assert.ok(contrast(token(`color-price-${side}-bg`), token(`color-price-${side}-mid`)) >= 4.5, `札の字 ${side}`)
// ⑤-32 A5 上のナビ・日経225 の切り替え・開いたメニューで選んでいる所は赤を使わない（赤は上昇だけ。12/30 オーナー: 案 A 白い地に紺の字）
const header = fs.readFileSync('components/layout/Header.tsx', 'utf8')
assert.doesNotMatch(header, /color-market-red/)
// 上のメニューは白い地に字だけ。選んでいる所は紺の字と 2px の下線（見本 06、オーナー 12/31）
assert.match(header, /active \? 'text-\[var\(--color-brand-700\)\]' : 'text-\[var\(--color-text-tertiary\)\]'/, 'ナビのアイコン')
assert.match(header, /function NavIcon[^]*?className=\{`inline-flex h-\[22px\] w-\[22px\] shrink-0 items-center justify-center sm:hidden /, '2 段目のアイコンは PC の幅で消し、スマホの幅で残す')
assert.match(header, /<header className="relative z-30 border-b border-\[var\(--color-border-default\)\] bg-white">/, 'header の下の線は薄い 1px、影なし（見本 06）')
assert.match(header, /border-b-2 px-1[^`]*\n\s+\? 'border-\[var\(--color-brand-700\)\] text-\[var\(--color-brand-700\)\]'\n\s+: 'border-transparent text-\[var\(--color-text-secondary\)\]/, 'ナビの項目')
assert.doesNotMatch(header, /#075aa7|#2a71b8|bg-\[var\(--color-brand-800\)\]/, '紺の地・紺の箱・紺の塗りのボタンとロゴの四角は使わない（上の段も見本 06 の新しい形）')
assert.match(header, /link\.active\n\s+\? 'border-\[var\(--color-brand-700\)\] text-\[var\(--color-brand-700\)\]'/, '日本株｜米国株｜商品は紺の字と下線')
assert.match(fs.readFileSync('app/globals.css', 'utf8'), /--color-text-placeholder: #5f6b7a;/, '入力欄の「例」の字')
assert.equal(header.match(/activeUniverse === 'nikkei225'\n\s+\? 'border-\[var\(--color-brand-700\)\] bg-white text-\[var\(--color-brand-700\)\]/g)?.length, 2, '日経225 の切り替え（広い・狭い）')
assert.match(header, /itemActive\n\s+\? 'border-\[var\(--color-brand-700\)\] bg-\[var\(--color-surface-subtle\)\] text-\[var\(--color-brand-900\)\]'/, 'メニューの今の頁')

// 字が乗る 5 か所は線の色を字や字の地に使わない（チップの地と字か STAGE_INK）
const chart = fs.readFileSync('components/charts/CandlestickChart.tsx', 'utf8')
assert.match(chart, /summaryBadgeStyle\(stageTone, \(summary\.stage != null && STAGE_INK\[summary\.stage\]\) \|\| stageTone\)/, '1 札の字')
assert.match(chart, /background: STAGE_CHIP_COLORS\[stage\]\?\.bg[^\n]*\n\s+color: STAGE_CHIP_COLORS\[stage\]\?\.text/, '2 塗りと字')
assert.match(fs.readFileSync('components/hex/HexStageMapView.tsx', 'utf8'), /color: STAGE_INK\[s\] \}\}>\{s\}/, '5 凡例の数字')
const timeline = fs.readFileSync('components/stock/StageTimeline.tsx', 'utf8')
assert.match(timeline, /background: run\.stage \? STAGE_CHIP_COLORS\[run\.stage\]\?\.bg[^\n]*\n\s+color: run\.stage \? STAGE_CHIP_COLORS\[run\.stage\]\?\.text/, '14 帯と字')
assert.doesNotMatch(timeline, /font-bold text-white'/, '14 帯の字を白に決めない')
assert.match(timeline, /background: STAGE_CHIP_COLORS\[stage\]\?\.bg,\n\s+color: STAGE_CHIP_COLORS\[stage\]\?\.text,/, '15 四角と字')
// 帯の hover は少し暗くする（明るくすると 1 の白い字が 4.5 を割る）。CSS の brightness は色の値をそのまま掛ける
assert.match(timeline, /cursor-pointer hover:brightness-95 /, '14 帯の hover')
assert.match(timeline, /className="stage-none relative/, '14 帯の記録なしは斜線')
for (const stage of [1, 2, 3, 4, 5, 6]) {
  const dim = (value: string) => hex(rgbOf(value).map((v) => v * 0.95))
  assert.ok(contrast(dim(STAGE_CHIP_COLORS[stage].bg), dim(STAGE_CHIP_COLORS[stage].text)) >= 4.5, `帯 ${stage} の hover の字が薄い`)
}
// 帯と凡例（13・16）はチップの地
assert.match(fs.readFileSync('components/stock/DailyStageBand.tsx', 'utf8'), /fill=\{STAGE_CHIP_COLORS\[segment\.stage\]\?\.bg\}/, '13 日足の帯')
assert.match(fs.readFileSync('components/stock/StockChartStagePanels.tsx', 'utf8'), /background: STAGE_CHIP_COLORS\[stage\]\.bg/, '16 帯の凡例')

console.log('stage-colors tests passed')
