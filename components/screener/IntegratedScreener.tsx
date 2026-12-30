'use client'

import Link from 'next/link'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Activity, CheckCircle2, ChevronDown, CircleHelp, Columns3, Filter, History, LoaderCircle, Plus, RefreshCw, RotateCcw, Save, ScanLine, Search, SlidersHorizontal, Sparkles, Trash2, TriangleAlert, X } from 'lucide-react'
import {
  DEFAULT_SCREENING_COLUMNS,
  SCREENING_CATEGORY_LABELS,
  SCREENING_METRICS,
  SCREENING_METRIC_MAP,
  SCREENING_PRESETS,
  isIntegratedScreeningSortKey,
  latestDataPendingNotice,
  type IntegratedScreeningResponse,
  type IntegratedScreeningResultRow,
  type IntegratedScreeningRow,
  type IntegratedScreeningSortKey,
  type ScreeningCondition,
  type ScreeningMetricKey,
  type ScreeningOperator,
} from '@/lib/integrated-screener'
import type { ScreenerReasonContract, ScreenerReasonItem } from '@/lib/screener-reason'
import type {
  SavedScreenChangeReasonContract,
  SavedScreenDefinitionContract,
  SavedScreenEvaluationDetail,
  SavedScreenEvaluationStatus,
} from '@/lib/screener-evaluation'
import {
  isCompleteScreeningCondition,
  type ScreenerNaturalLanguageProposal,
} from '@/lib/screener-natural-language'
import { StockPreviewTrigger } from '@/components/stock-preview/StockPreviewTrigger'
import { takeSavedConditionParam } from '@/components/explore/explore-links'
import { StageCode } from '@/components/ui/StageCode'
import { DataTable, type DataColumn } from '@/components/ui/DataTable'
import { parsePendingTableScroll, tableScrollAfterResponse, tableSearchKey, type PendingTableScroll } from '@/components/screener/table-scroll'
import { Sparkline } from '@/components/ui/Sparkline'
import { MlProbabilityNote, probabilityColumn, type ProbKey } from '@/components/screener/MlProbability'
import { changeToneClass, formatChangePct, formatLargeJp, formatPrice, NO_VALUE } from '@/lib/table-format'

const STATE_KEY = 'stockboard_integrated_screener_state_v1'
const SAVED_KEY = 'stockboard_integrated_screener_saved_v1'
const SCROLL_KEY = 'stockboard_integrated_screener_scroll_v1'
// 結果の表は 72vh の箱の中で縦に動く（T3a）。詳細から戻ったとき、窓の位置（SCROLL_KEY）と一緒に箱の中の位置も戻す。1 回使ったら消す
const TABLE_SCROLL_KEY = 'stockboard_integrated_screener_table_scroll_v1'
// 見本の案D の列として先に出す指標（T3a）。「選んだ指標」の列と列の選び方には重ねて出さない（保存した列の値はそのまま持つ）
const FIXED_COLUMN_METRICS: ReadonlySet<ScreeningMetricKey> = new Set(['marketSegment', 'sector17', 'sector33', 'majorCategory', 'stageCode', 'price', 'marketCap'])

interface ScreenState {
  asOf: string
  conditions: ScreeningCondition[]
  sort: IntegratedScreeningSortKey
  direction: 'asc' | 'desc'
  columns: ScreeningMetricKey[]
  page: number
}

interface LegacySavedScreen {
  id: string
  name: string
  state: ScreenState
}

const defaultState: ScreenState = {
  asOf: '', conditions: [], sort: 'marketCap', direction: 'desc', columns: DEFAULT_SCREENING_COLUMNS, page: 0,
}

const OPERATOR_LABELS: Record<ScreeningOperator, string> = {
  gte: '以上', gt: 'より大きい', lte: '以下', lt: '未満', eq: '一致', between: '範囲', in: 'いずれか', has_data: 'データあり',
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function encodeState(state: ScreenState): string {
  return encodeURIComponent(JSON.stringify({ ...state, asOf: state.asOf || undefined }))
}

function parseState(value: string | null): ScreenState | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Partial<ScreenState>
    const conditions = Array.isArray(parsed.conditions)
      ? parsed.conditions.filter((condition) => condition && SCREENING_METRIC_MAP.has(condition.metric))
      : []
    const columns = Array.isArray(parsed.columns) ? parsed.columns.filter((column) => SCREENING_METRIC_MAP.has(column)) : DEFAULT_SCREENING_COLUMNS
    return {
      asOf: typeof parsed.asOf === 'string' ? parsed.asOf : '', conditions,
      sort: isIntegratedScreeningSortKey(parsed.sort) ? parsed.sort : 'marketCap',
      direction: parsed.direction === 'asc' ? 'asc' : 'desc', columns: columns.length > 0 ? columns : DEFAULT_SCREENING_COLUMNS,
      page: Number.isInteger(parsed.page) && Number(parsed.page) >= 0 ? Number(parsed.page) : 0,
    }
  } catch {
    return null
  }
}

// マイナスは「−」、0 に丸まる値は符号なし（決まり 2.4、⑤の読み 12/30）
function fmtNumber(value: number | null, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const text = Math.abs(value).toLocaleString('ja-JP', { maximumFractionDigits: digits })
  return value < 0 && text !== '0' ? `−${text}` : text
}

// 大きな数は表の部品の書き方（万・億・兆、有効数字 3〜4 桁、1,820億・1.15兆）。日本株の表（T1）と同じ
const fmtCurrency = (value: number | null): string => formatLargeJp(value)

// 条件の要約は前の書き方のまま（表の 3〜4 桁に丸めると、検索に使う値と違って見える。Codex 12/30）。マイナスだけ「−」
function fmtConditionCurrency(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  const sign = value < 0 ? '−' : ''
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}兆円`
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(1)}億円`
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(1)}万円`
  return `${sign}${abs.toLocaleString('ja-JP')}円`
}

function formatValue(row: IntegratedScreeningRow, key: ScreeningMetricKey): string {
  const definition = SCREENING_METRIC_MAP.get(key)!
  const value = row[key as keyof IntegratedScreeningRow]
  if (value == null || value === '') return '—'
  if (definition.valueType === 'currency') return fmtCurrency(Number(value))
  if (definition.valueType === 'percent') return `${fmtNumber(Number(value))}%`
  if (definition.valueType === 'stage') return `S${value}`
  if (definition.valueType === 'boolean') return value ? 'あり' : 'なし'
  if (definition.valueType === 'number') return `${fmtNumber(Number(value))}${definition.unit ?? ''}`
  return String(value)
}

function conditionSummary(condition: ScreeningCondition): string {
  const metric = SCREENING_METRIC_MAP.get(condition.metric)
  if (!metric) return ''
  const operator = OPERATOR_LABELS[condition.operator]
  const format = (value: unknown): string => {
    if (value == null) return ''
    const option = metric.options?.find((item) => String(item.value) === String(value))
    if (option) return option.label
    if (metric.valueType === 'currency') return fmtConditionCurrency(Number(value))
    if (metric.valueType === 'percent') return `${fmtNumber(Number(value))}%`
    if (metric.valueType === 'stage') return `Stage ${value}`
    if (metric.valueType === 'boolean') return value ? 'あり' : 'なし'
    if (metric.valueType === 'number') return `${fmtNumber(Number(value))}${metric.unit ?? ''}`
    return String(value)
  }
  const value = Array.isArray(condition.value) ? condition.value.map(format).join(', ') : format(condition.value)
  return condition.operator === 'has_data' ? `${metric.label}: ${operator}` : `${metric.label} ${operator} ${value}${condition.valueTo != null ? `〜${format(condition.valueTo)}` : ''}`
}

function coverageFor(response: IntegratedScreeningResponse | null, metric: ScreeningMetricKey): number | null {
  return response?.coverage.find((item) => item.metric === metric)?.percent ?? null
}

function ReasonList({ items, empty }: { items: ScreenerReasonItem[]; empty: string }) {
  if (items.length === 0) return <p className="py-2 text-[10px] leading-5 text-[var(--color-text-muted)]">{empty}</p>
  return <ul className="divide-y divide-[var(--color-border-subtle)]">
    {items.map((item) => <li key={item.id} className="py-2 first:pt-1">
      <p className="text-[11px] font-bold leading-5 text-[var(--color-text-primary)]">{item.message}</p>
      <p className="mt-0.5 text-[9px] leading-4 text-[var(--color-text-muted)]">
        {item.source.sourceMetric} / 基準 {item.source.asOf}{item.source.sourceDate ? ` / データ ${item.source.sourceDate.slice(0, 10)}` : ''}
      </p>
    </li>)}
  </ul>
}

function ReasonPanel({ reason, loading, error, onClose }: {
  reason: ScreenerReasonContract | null
  loading: boolean
  error: string | null
  onClose?: () => void
}) {
  return <div className="bg-sky-50/45 px-3 py-3 max-[640px]:px-3">
    <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-default)] pb-2">
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <h3 className="truncate text-[12px] font-black text-[var(--color-brand-900)]">{reason ? `${reason.ticker} ${reason.name}` : '通過理由を確認'}</h3>
          {reason && <span className="shrink-0 text-[9px] text-[var(--color-text-muted)]">基準 {reason.asOf}</span>}
        </div>
        <p className="mt-0.5 text-[9px] text-[var(--color-text-muted)]">条件判定と同じServing値による再現可能な事実説明</p>
      </div>
      {onClose && <button type="button" onClick={onClose} className="inline-flex h-7 w-7 shrink-0 items-center justify-center border border-[var(--color-border-default)] bg-white" aria-label="理由を閉じる"><X size={13} /></button>}
    </div>
    {loading && <div className="flex h-24 items-center justify-center gap-2 text-[11px] text-[var(--color-text-muted)]"><LoaderCircle size={14} className="animate-spin" />理由を取得しています…</div>}
    {error && <div className="my-3 border border-rose-200 bg-rose-50 p-2 text-[10px] text-rose-800">{error}</div>}
    {reason && !loading && !error && <>
      <div className="grid grid-cols-3 divide-x divide-[var(--color-border-default)] max-[640px]:grid-cols-1 max-[640px]:divide-x-0 max-[640px]:divide-y">
        <section className="pr-3 max-[640px]:py-2 max-[640px]:pr-0">
          <h4 className="flex items-center gap-1 text-[10px] font-black text-emerald-800"><CheckCircle2 size={12} />条件に該当した理由</h4>
          <ReasonList items={reason.matchedConditions} empty="抽出条件は設定されていません。" />
        </section>
        <section className="px-3 max-[640px]:px-0 max-[640px]:py-2">
          <h4 className="flex items-center gap-1 text-[10px] font-black text-sky-800"><ScanLine size={12} />条件外の参考情報</h4>
          <ReasonList items={reason.supportingFacts} empty="比較可能な追加事実はありません。" />
        </section>
        <section className="pl-3 max-[640px]:py-2 max-[640px]:pl-0">
          <h4 className="flex items-center gap-1 text-[10px] font-black text-amber-800"><TriangleAlert size={12} />注意すべき事実</h4>
          <ReasonList items={reason.cautions} empty="今回のルールで追加表示する注意事実はありません。" />
        </section>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--color-border-default)] pt-2 text-[9px] text-[var(--color-text-muted)]">
        <span>{reason.disclaimer}</span><span>Reason API {reason.elapsedMs}ms{reason.cacheHit ? ' / cache' : ''}</span>
      </div>
    </>}
  </div>
}

function ChangeReasonPanel({ reason, loading, error, onClose }: {
  reason: SavedScreenChangeReasonContract | null
  loading: boolean
  error: string | null
  onClose?: () => void
}) {
  return <div className="bg-sky-50/45 px-3 py-3">
    <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border-default)] pb-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="truncate text-[12px] font-black text-[var(--color-brand-900)]">{reason ? `${reason.ticker} ${reason.name}` : '変化理由を確認'}</h3>
          {reason && <span className={`border px-1.5 py-0.5 text-[9px] font-black ${reason.status === 'NEW' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-rose-300 bg-rose-50 text-rose-800'}`}>{reason.status}</span>}
        </div>
        <p className="mt-0.5 text-[9px] text-[var(--color-text-muted)]">{reason ? `${reason.previousAsOf ?? '初回'} → ${reason.currentAsOf} / ${reason.summary}` : '前回と今回を同じPIT条件で比較'}</p>
      </div>
      {onClose && <button type="button" onClick={onClose} className="inline-flex h-7 w-7 shrink-0 items-center justify-center border border-[var(--color-border-default)] bg-white" aria-label="変化理由を閉じる"><X size={13} /></button>}
    </div>
    {loading && <div className="flex h-24 items-center justify-center gap-2 text-[11px] text-[var(--color-text-muted)]"><LoaderCircle size={14} className="animate-spin" />差分を取得しています…</div>}
    {error && <div className="my-3 border border-rose-200 bg-rose-50 p-2 text-[10px] text-rose-800">{error}</div>}
    {reason && !loading && !error && <>
      <div className="grid grid-cols-2 divide-x divide-[var(--color-border-default)] max-[640px]:grid-cols-1 max-[640px]:divide-x-0 max-[640px]:divide-y">
        <section className="pr-3 max-[640px]:pb-2 max-[640px]:pr-0">
          <h4 className="text-[10px] font-black text-[var(--color-brand-900)]">条件の成立変化</h4>
          {reason.conditionChanges.length === 0
            ? <p className="py-2 text-[10px] text-[var(--color-text-muted)]">条件値または対象データの変化で集合が変わりました。</p>
            : <ul className="divide-y divide-[var(--color-border-subtle)]">{reason.conditionChanges.map((item) => <li key={item.id} className="py-2"><p className="text-[11px] font-bold leading-5">{item.message}</p><p className="text-[9px] text-[var(--color-text-muted)]">{item.source.sourceMetric} / {item.source.previousAsOf ?? 'データなし'} → {item.source.currentAsOf}</p></li>)}</ul>}
        </section>
        <section className="pl-3 max-[640px]:pt-2 max-[640px]:pl-0">
          <h4 className="text-[10px] font-black text-[var(--color-brand-900)]">参考になる構造変化</h4>
          {reason.contextChanges.length === 0
            ? <p className="py-2 text-[10px] text-[var(--color-text-muted)]">主要な構造・予想・Valuation差分はありません。</p>
            : <ul className="divide-y divide-[var(--color-border-subtle)]">{reason.contextChanges.slice(0, 6).map((item) => <li key={item.id} className="py-2 text-[10px] font-bold leading-5">{item.message}</li>)}</ul>}
        </section>
      </div>
      {reason.reason && <div className="mt-2 border-t border-[var(--color-border-default)] pt-2">
        <h4 className="text-[10px] font-black text-[var(--color-brand-900)]">{reason.status === 'NEW' ? '今回の条件一致理由' : '前回時点の一致理由'}</h4>
        <ReasonList items={reason.reason.matchedConditions} empty="一致理由がありません。" />
      </div>}
      <div className="mt-2 flex flex-wrap justify-between gap-1 border-t border-[var(--color-border-default)] pt-2 text-[9px] text-[var(--color-text-muted)]"><span>{reason.disclaimer}</span><span>Reason API {reason.elapsedMs}ms</span></div>
    </>}
  </div>
}

function ConditionEditor({
  condition, response, onChange, onRemove,
}: {
  condition: ScreeningCondition
  response: IntegratedScreeningResponse | null
  onChange: (next: ScreeningCondition) => void
  onRemove: () => void
}) {
  const metric = SCREENING_METRIC_MAP.get(condition.metric) ?? SCREENING_METRICS[0]
  const serverOptions = response?.options[condition.metric] ?? []
  const options = metric.options ?? serverOptions.map((option) => ({ value: option.value, label: `${option.value}（${option.count}）` }))
  const coverage = coverageFor(response, condition.metric)
  const warning = metric.coverageWarningBelow != null && coverage != null && coverage < metric.coverageWarningBelow
  const value = Array.isArray(condition.value) ? condition.value.join(',') : String(condition.value ?? '')
  return <div className="border border-[var(--color-border-default)] bg-white p-2">
    <div className="grid grid-cols-[minmax(0,1.45fr)_minmax(92px,0.75fr)_minmax(88px,1fr)_32px] gap-1.5 max-[640px]:grid-cols-[1fr_92px_32px]">
      <select value={condition.metric} onChange={(event) => {
        const nextMetric = event.target.value as ScreeningMetricKey
        const nextDefinition = SCREENING_METRIC_MAP.get(nextMetric)!
        onChange({ id: condition.id, metric: nextMetric, operator: nextDefinition.operators[0], value: nextDefinition.valueType === 'boolean' ? true : '' })
      }} className="h-8 min-w-0 border border-[var(--color-border-default)] bg-white px-2 text-[11px] font-bold">
        {Object.entries(SCREENING_CATEGORY_LABELS).map(([category, label]) => <optgroup key={category} label={label}>
          {SCREENING_METRICS.filter((item) => item.category === category).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </optgroup>)}
      </select>
      <select value={condition.operator} onChange={(event) => onChange({ ...condition, operator: event.target.value as ScreeningOperator })} className="h-8 border border-[var(--color-border-default)] bg-white px-1.5 text-[11px]">
        {metric.operators.map((operator) => <option key={operator} value={operator}>{OPERATOR_LABELS[operator]}</option>)}
      </select>
      {condition.operator !== 'has_data' && condition.operator === 'in' ? (
        <input
          type="text"
          value={value}
          onChange={(event) => onChange({
            ...condition,
            value: event.target.value.split(',').map((item) => item.trim()).filter(Boolean).map((item) => metric.valueType === 'stage' ? Number(item) : item),
          })}
          className="h-8 min-w-0 border border-[var(--color-border-default)] px-2 text-[11px] max-[640px]:col-span-2"
          placeholder="例: 2,3"
        />
      ) : condition.operator !== 'has_data' && (options.length > 0 ? (
        <select value={value} onChange={(event) => onChange({ ...condition, value: metric.valueType === 'stage' ? Number(event.target.value) : metric.valueType === 'boolean' ? event.target.value === 'true' : event.target.value })} className="h-8 min-w-0 border border-[var(--color-border-default)] bg-white px-2 text-[11px] max-[640px]:col-span-2">
          <option value="">選択</option>
          {options.map((option) => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
        </select>
      ) : (
        <div className="flex min-w-0 gap-1 max-[640px]:col-span-2">
          <input type={metric.valueType === 'text' ? 'text' : 'number'} value={value} onChange={(event) => onChange({ ...condition, value: metric.valueType === 'text' ? event.target.value : event.target.value === '' ? '' : Number(event.target.value) })} className="h-8 min-w-0 flex-1 border border-[var(--color-border-default)] px-2 text-[11px]" placeholder="値" />
          {condition.operator === 'between' && <input type="number" value={condition.valueTo ?? ''} onChange={(event) => onChange({ ...condition, valueTo: event.target.value === '' ? undefined : Number(event.target.value) })} className="h-8 min-w-0 flex-1 border border-[var(--color-border-default)] px-2 text-[11px]" placeholder="上限" />}
        </div>
      ))}
      {condition.operator === 'has_data' && <div className="flex h-8 items-center px-2 text-[11px] text-[var(--color-text-muted)] max-[640px]:col-span-2">欠損・N/A・N/Mを除外</div>}
      <button type="button" onClick={onRemove} className="inline-flex h-8 w-8 items-center justify-center border border-[var(--color-border-default)] text-[var(--color-text-muted)]" aria-label={`${metric.label}条件を削除`}><Trash2 size={13} /></button>
    </div>
    <div className={`mt-1 text-[10px] ${warning ? 'font-bold text-amber-700' : 'text-[var(--color-text-muted)]'}`}>
      {coverage == null ? 'カバレッジ計算中' : `利用可能 ${coverage.toFixed(1)}%`}{warning ? '：低カバレッジのため母数に注意' : ''}
    </div>
  </div>
}

export function IntegratedScreener() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const initialised = useRef(false)
  const tableRef = useRef<HTMLDivElement>(null)
  // 詳細から戻った時に戻す箱の中の位置（同じ検索の結果にだけ）。responseKey は届いた結果の検索、shownKey は描いた結果の検索
  const pendingTableScroll = useRef<PendingTableScroll | null>(null)
  const responseKey = useRef<string | null>(null)
  const shownKey = useRef<string | null>(null)
  // 「保存した条件」の一覧から開いた保存条件の id（保存条件の一覧を読んだ後に開く）
  const requestedSavedId = useRef<string | null>(null)
  const [state, setState] = useState<ScreenState>(defaultState)
  const [ready, setReady] = useState(false)
  const [response, setResponse] = useState<IntegratedScreeningResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [conditionsOpen, setConditionsOpen] = useState(false)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [saved, setSaved] = useState<SavedScreenDefinitionContract[]>([])
  const [savedLoading, setSavedLoading] = useState(false)
  const [savedError, setSavedError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null)
  const [openSavedId, setOpenSavedId] = useState<string | null>(null)
  const [savedStatus, setSavedStatus] = useState<SavedScreenEvaluationStatus>('NEW')
  const [savedEvaluationId, setSavedEvaluationId] = useState<string | null>(null)
  const [savedOffset, setSavedOffset] = useState(0)
  const [savedDetail, setSavedDetail] = useState<SavedScreenEvaluationDetail | null>(null)
  const [savedDetailLoading, setSavedDetailLoading] = useState(false)
  const [openChangeReasonKey, setOpenChangeReasonKey] = useState<string | null>(null)
  const [changeReasonByKey, setChangeReasonByKey] = useState<Record<string, SavedScreenChangeReasonContract>>({})
  const [changeReasonLoadingKey, setChangeReasonLoadingKey] = useState<string | null>(null)
  const [changeReasonErrorByKey, setChangeReasonErrorByKey] = useState<Record<string, string>>({})
  const [saveName, setSaveName] = useState('')
  const [openReasonKey, setOpenReasonKey] = useState<string | null>(null)
  const [reasonByKey, setReasonByKey] = useState<Record<string, ScreenerReasonContract>>({})
  const [reasonLoadingKey, setReasonLoadingKey] = useState<string | null>(null)
  const [reasonErrorByKey, setReasonErrorByKey] = useState<Record<string, string>>({})
  const [naturalQuery, setNaturalQuery] = useState('')
  const [naturalProposal, setNaturalProposal] = useState<ScreenerNaturalLanguageProposal | null>(null)
  const [naturalLoading, setNaturalLoading] = useState(false)
  const [naturalError, setNaturalError] = useState<string | null>(null)
  const [naturalEditing, setNaturalEditing] = useState(false)

  useEffect(() => {
    if (initialised.current) return
    requestedSavedId.current = takeSavedConditionParam()
    const fromUrl = parseState(searchParams.get('screen'))
    const fromStorage = parseState(window.localStorage.getItem(STATE_KEY))
    setState(fromUrl ?? fromStorage ?? defaultState)
    initialised.current = true
    setReady(true)
    const restore = Number(window.sessionStorage.getItem(SCROLL_KEY) ?? 0)
    if (restore > 0) requestAnimationFrame(() => window.scrollTo(0, restore))
    pendingTableScroll.current = parsePendingTableScroll(window.sessionStorage.getItem(TABLE_SCROLL_KEY))
    window.sessionStorage.removeItem(TABLE_SCROLL_KEY)
  }, [searchParams])

  // 新しい結果を描いたら、箱の中の位置を決める（components/screener/table-scroll.ts）。見出しが止まるので、検索が変わったら
  // 下の方で並べ替えても上位の行から見せる。表示列だけを変えた時は動かさない。詳細から戻った時は同じ検索の結果にだけ戻す
  useEffect(() => {
    const box = tableRef.current?.firstElementChild
    if (!response || !(box instanceof HTMLElement) || responseKey.current == null) return
    const top = tableScrollAfterResponse(pendingTableScroll.current, responseKey.current, shownKey.current)
    if (top != null) box.scrollTop = top
    pendingTableScroll.current = null
    shownKey.current = responseKey.current
  }, [response])

  // 20日の値動き（③ T4 の API）。描いている 100 行の銘柄だけを、一覧と同じ日（snapshotDate）までで読む。全銘柄は読まない
  const [sparklines, setSparklines] = useState<{ response: IntegratedScreeningResponse; series: Record<string, number[]> } | null>(null)
  useEffect(() => {
    if (!response || response.rows.length === 0) return
    const controller = new AbortController()
    const tickers = response.rows.map((row) => row.ticker).slice(0, 500).join(',')
    fetch(`/api/screener/sparklines?${new URLSearchParams({ date: response.snapshotDate, tickers })}`, { cache: 'no-store', signal: controller.signal })
      .then((result) => (result.ok ? result.json() : null))
      .then((body: { series?: Record<string, number[]> } | null) => setSparklines({ response, series: body?.series ?? {} }))
      // 中断（次の結果に替わった）ときは空けたまま。通信が切れた・読めなかったときは、HTTP の失敗と同じく「—」（Codex 12/30）
      .catch((cause) => { if ((cause as Error).name !== 'AbortError') setSparklines({ response, series: {} }) })
    return () => controller.abort()
  }, [response])

  useEffect(() => {
    if (!ready) return
    let cancelled = false
    const load = async () => {
      setSavedLoading(true)
      setSavedError(null)
      try {
        let legacy: LegacySavedScreen[] = []
        try { legacy = JSON.parse(window.localStorage.getItem(SAVED_KEY) ?? '[]') as LegacySavedScreen[] } catch { legacy = [] }
        const first = await fetch('/api/integrated-screener/saved', { cache: 'no-store' })
        const firstPayload = await first.json() as { definitions?: SavedScreenDefinitionContract[]; message?: string }
        if (!first.ok) throw new Error(firstPayload.message ?? '保存条件を取得できませんでした。')
        const knownNames = new Set((firstPayload.definitions ?? []).map((item) => item.name))
        for (const item of legacy.filter((entry) => entry?.name && entry?.state && !knownNames.has(entry.name))) {
          await fetch('/api/integrated-screener/saved', {
            method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id, name: item.name, state: item.state, evaluate: false }),
          })
        }
        const result = legacy.some((entry) => entry?.name && !knownNames.has(entry.name))
          ? await fetch('/api/integrated-screener/saved', { cache: 'no-store' })
          : first
        const payload = result === first ? firstPayload : await result.json() as { definitions?: SavedScreenDefinitionContract[]; message?: string }
        if (!result.ok) throw new Error(payload.message ?? '保存条件を取得できませんでした。')
        if (cancelled) return
        const definitions = payload.definitions ?? []
        setSaved(definitions)
        const requestedId = requestedSavedId.current
        requestedSavedId.current = null
        const requested = definitions.find((item) => item.id === requestedId)
        if (requested) {
          setState({ ...requested.state, asOf: requested.state.asOf ?? '', page: 0 })
          openSavedDefinition(requested)
        } else if (requestedId) {
          setSavedError('開こうとした保存条件が見つかりませんでした（削除された可能性があります）。')
        }
      } catch (cause) {
        if (!cancelled) setSavedError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (!cancelled) setSavedLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [ready])

  useEffect(() => {
    if (!ready) return
    const encoded = encodeState(state)
    window.localStorage.setItem(STATE_KEY, encoded)
    const params = new URLSearchParams(window.location.search)
    params.set('screen', encoded)
    router.replace(`/explore?${params.toString()}`, { scroll: false })
    if (!state.conditions.every(isCompleteScreeningCondition)) {
      setLoading(false)
      setResponse(null)
      setError('条件の値を入力すると検索を実行します。')
      return
    }
    const controller = new AbortController()
    const key = tableSearchKey(state)
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError(null)
      fetch('/api/integrated-screener', {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asOf: state.asOf || null, conditions: state.conditions, sort: state.sort, direction: state.direction, limit: 100, offset: state.page * 100 }),
      }).then(async (result) => {
        const payload = await result.json() as IntegratedScreeningResponse & { message?: string }
        if (!result.ok) throw new Error(payload.message ?? '統合スクリーナーの取得に失敗しました。')
        responseKey.current = key
        setResponse(payload)
      }).catch((cause) => {
        if ((cause as Error).name === 'AbortError') return
        // 前の検索の行を、選んだ条件・基準日の結果に見せない（通信の失敗も同じ）
        setResponse(null)
        setError(cause instanceof Error ? cause.message : String(cause))
        // 戻す位置は、失敗した後の別の検索に使わない
        pendingTableScroll.current = null
      }).finally(() => setLoading(false))
    }, 180)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [ready, router, state])

  const addCondition = (metric: ScreeningMetricKey = 'roe') => {
    const definition = SCREENING_METRIC_MAP.get(metric)!
    setState((current) => ({ ...current, page: 0, conditions: [...current.conditions, { id: newId(), metric, operator: definition.operators[0], value: definition.valueType === 'boolean' ? true : '' }] }))
    setConditionsOpen(true)
  }

  const applyPreset = (presetId: string) => {
    const preset = SCREENING_PRESETS.find((item) => item.id === presetId)
    if (!preset) return
    setState((current) => ({ ...current, page: 0, conditions: preset.conditions.map((condition) => ({ ...condition, id: newId() })) }))
    setConditionsOpen(true)
  }

  const generateNaturalProposal = async () => {
    const query = naturalQuery.trim()
    if (!query || naturalLoading) return
    setNaturalLoading(true)
    setNaturalError(null)
    try {
      const result = await fetch('/api/integrated-screener/interpret', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      })
      const payload = await result.json() as ScreenerNaturalLanguageProposal & { message?: string }
      if (!result.ok) throw new Error(payload.message ?? '条件候補を作成できませんでした。')
      setNaturalProposal(payload)
      setNaturalEditing(false)
    } catch (cause) {
      setNaturalError(cause instanceof Error ? cause.message : String(cause))
      setNaturalProposal(null)
    } finally {
      setNaturalLoading(false)
    }
  }

  const applyNaturalProposal = () => {
    if (!naturalProposal || naturalProposal.conditions.length === 0) return
    if (!naturalProposal.conditions.every(isCompleteScreeningCondition)) {
      setNaturalError('未入力または不正な条件があります。条件を編集してください。')
      setNaturalEditing(true)
      return
    }
    setState((current) => ({
      ...current,
      page: 0,
      conditions: naturalProposal.conditions.map((condition) => ({ ...condition, id: newId() })),
    }))
    setConditionsOpen(false)
    setNaturalProposal(null)
    setNaturalEditing(false)
    setNaturalError(null)
  }

  const saveCurrent = async () => {
    const name = saveName.trim()
    if (!name || saving || !state.conditions.every(isCompleteScreeningCondition)) return
    setSaving(true)
    setSavedError(null)
    try {
      const existing = saved.find((item) => item.name === name)
      const result = await fetch('/api/integrated-screener/saved', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: existing?.id ?? newId(), name, state, evaluate: true }),
      })
      const payload = await result.json() as { definition?: SavedScreenDefinitionContract; message?: string }
      if (!result.ok || !payload.definition) throw new Error(payload.message ?? '保存条件を保存できませんでした。')
      const next = [payload.definition, ...saved.filter((item) => item.id !== payload.definition!.id && item.name !== name)]
      setSaved(next)
      window.localStorage.setItem(SAVED_KEY, JSON.stringify(next.map((item) => ({ id: item.id, name: item.name, state: item.state }))))
      setSaveName('')
      setOpenSavedId(payload.definition.id)
      const preferred = (payload.definition.latestEvaluation?.newCount ?? 0) > 0 ? 'NEW' : 'STAY'
      setSavedStatus(preferred)
      setSavedEvaluationId(payload.definition.latestEvaluation?.evaluationId ?? null)
      if (payload.definition.latestEvaluation) await fetchSavedDetail(payload.definition.id, preferred, payload.definition.latestEvaluation.evaluationId, 0)
    } catch (cause) {
      setSavedError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  const fetchSavedDetail = async (definitionId: string, status: SavedScreenEvaluationStatus, evaluationId?: string | null, offset = 0) => {
    setSavedDetailLoading(true)
    setSavedError(null)
    setOpenChangeReasonKey(null)
    try {
      const params = new URLSearchParams({ status, limit: '50', offset: String(offset) })
      if (evaluationId) params.set('evaluation_id', evaluationId)
      const result = await fetch(`/api/integrated-screener/saved/${encodeURIComponent(definitionId)}?${params}`, { cache: 'no-store' })
      const payload = await result.json() as SavedScreenEvaluationDetail & { message?: string }
      if (!result.ok) throw new Error(payload.message ?? '評価履歴を取得できませんでした。')
      setSavedDetail(payload)
      setSavedEvaluationId(payload.evaluation.evaluationId)
      setSavedOffset(payload.offset)
    } catch (cause) {
      setSavedDetail(null)
      setSavedError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSavedDetailLoading(false)
    }
  }

  const openSavedDefinition = (definition: SavedScreenDefinitionContract) => {
    if (openSavedId === definition.id) {
      setOpenSavedId(null)
      setSavedDetail(null)
      return
    }
    setOpenSavedId(definition.id)
    if (!definition.latestEvaluation) {
      setSavedDetail(null)
      return
    }
    const status: SavedScreenEvaluationStatus = definition.latestEvaluation.newCount > 0 ? 'NEW' : 'STAY'
    setSavedStatus(status)
    setSavedEvaluationId(definition.latestEvaluation.evaluationId)
    void fetchSavedDetail(definition.id, status, definition.latestEvaluation.evaluationId, 0)
  }

  const evaluateSaved = async (definitionId: string) => {
    if (evaluatingId) return
    setEvaluatingId(definitionId)
    setSavedError(null)
    try {
      const result = await fetch(`/api/integrated-screener/saved/${encodeURIComponent(definitionId)}`, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
      const payload = await result.json() as { message?: string }
      if (!result.ok) throw new Error(payload.message ?? '保存条件を再評価できませんでした。')
      const listResult = await fetch('/api/integrated-screener/saved', { cache: 'no-store' })
      const listPayload = await listResult.json() as { definitions?: SavedScreenDefinitionContract[]; message?: string }
      if (!listResult.ok) throw new Error(listPayload.message ?? '保存条件を再取得できませんでした。')
      const definitions = listPayload.definitions ?? []
      setSaved(definitions)
      const target = definitions.find((item) => item.id === definitionId)
      if (target?.latestEvaluation) {
        const status: SavedScreenEvaluationStatus = target.latestEvaluation.newCount > 0 ? 'NEW' : 'STAY'
        setOpenSavedId(definitionId)
        setSavedStatus(status)
        await fetchSavedDetail(definitionId, status, target.latestEvaluation.evaluationId, 0)
      }
    } catch (cause) {
      setSavedError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEvaluatingId(null)
    }
  }

  const selectSavedStatus = (status: SavedScreenEvaluationStatus) => {
    if (!openSavedId || !savedEvaluationId) return
    setSavedStatus(status)
    void fetchSavedDetail(openSavedId, status, savedEvaluationId, 0)
  }

  const toggleChangeReason = async (ticker: string) => {
    if (!openSavedId || !savedEvaluationId) return
    const key = `${savedEvaluationId}:${ticker}`
    if (openChangeReasonKey === key) {
      setOpenChangeReasonKey(null)
      return
    }
    setOpenChangeReasonKey(key)
    if (changeReasonByKey[key]) return
    setChangeReasonLoadingKey(key)
    setChangeReasonErrorByKey((current) => ({ ...current, [key]: '' }))
    try {
      const params = new URLSearchParams({ evaluation_id: savedEvaluationId, ticker })
      const result = await fetch(`/api/integrated-screener/saved/${encodeURIComponent(openSavedId)}/reason?${params}`, { cache: 'no-store' })
      const payload = await result.json() as SavedScreenChangeReasonContract & { message?: string }
      if (!result.ok) throw new Error(payload.message ?? '変化理由を取得できませんでした。')
      setChangeReasonByKey((current) => ({ ...current, [key]: payload }))
    } catch (cause) {
      setChangeReasonErrorByKey((current) => ({ ...current, [key]: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setChangeReasonLoadingKey((current) => current === key ? null : current)
    }
  }

  const reasonKeyFor = (ticker: string) => JSON.stringify({ ticker, asOf: response?.asOf ?? state.asOf, conditions: state.conditions })

  const toggleReason = async (row: IntegratedScreeningRow) => {
    const key = reasonKeyFor(row.ticker)
    if (openReasonKey === key) {
      setOpenReasonKey(null)
      return
    }
    setOpenReasonKey(key)
    if (reasonByKey[key]) return
    setReasonLoadingKey(key)
    setReasonErrorByKey((current) => ({ ...current, [key]: '' }))
    try {
      const result = await fetch('/api/integrated-screener/reason', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: row.ticker, asOf: (response?.asOf ?? state.asOf) || null, conditions: state.conditions }),
      })
      const payload = await result.json() as ScreenerReasonContract & { message?: string }
      if (!result.ok) throw new Error(payload.message ?? '理由の取得に失敗しました。')
      setReasonByKey((current) => ({ ...current, [key]: payload }))
    } catch (cause) {
      setReasonErrorByKey((current) => ({ ...current, [key]: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setReasonLoadingKey((current) => current === key ? null : current)
    }
  }

  const visibleColumns = state.columns.filter((column) => SCREENING_METRIC_MAP.has(column) && !FIXED_COLUMN_METRICS.has(column))
  const sortBy = (key: string) => {
    if (!isIntegratedScreeningSortKey(key)) return
    setState((current) => ({ ...current, page: 0, sort: key, direction: current.sort === key && current.direction === 'desc' ? 'asc' : 'desc' }))
  }
  // 結果の表の列（見本の案D）。先に案D の列（今の API で出せるもの）、その後ろにユーザーが選んだ指標。並べ替えはサーバー（指標の key）
  // 字の列の見た目は日本株 従来テクニカルの表（JpScreenerClient の案D の列）と同じ
  const text = (key: 'sector17' | 'majorCategory', label: string, width: string, className = ''): DataColumn<IntegratedScreeningResultRow> => ({
    key, label, group: '市場・業種', sortKey: key, width, className: `truncate ${className}`.trim(),
    title: (row) => row[key] || undefined,
    cell: (row) => row[key] || '—',
  })
  // 終値・前日比・20日騰落・出来高・売買代金は、全部サーバーが結んだ ohlcv_daily の同じ行（並べ替えもその値。③ T3b）
  const pct = (key: 'change1d' | 'return20d', label: string): DataColumn<IntegratedScreeningResultRow> => ({
    key, label, group: '値動き', sortKey: key, align: 'right', width: 'w-[80px]',
    className: (row) => `font-mono ${changeToneClass(row[key])}`,
    cell: (row) => formatChangePct(row[key]),
  })
  const prob = (key: ProbKey, label: string, horizon: 10 | 20, color: string, divider = false) => probabilityColumn<IntegratedScreeningResultRow>(response?.mlProbability ?? null, key, label, horizon, color, divider)
  const resultColumns: DataColumn<IntegratedScreeningResultRow>[] = [
    {
      // スマホ（640 未満）は 160px（248px だと止めた列が箱の 7 割を覆った。オーナー 12/30）。欄の中は 160−8×2−罫線 1＝143px、
      // のぞき見の四角 2 つ（24px×2＋間 2px）と理由の四角 24px、間 4px×2 を引いて、コードと名前に 61px（コード 4 字と名前 1〜2 字。名前はのぞき見と欄の title で読める。Codex 12/30）
      key: 'stock', label: 'コード・銘柄名', group: '銘柄', width: 'w-[248px] max-[640px]:w-[160px] min-[1600px]:w-[360px]',
      title: (row) => `${row.ticker} ${row.name}`,
      cell: (row) => {
        const reasonOpen = openReasonKey === reasonKeyFor(row.ticker)
        return <span className="flex min-w-0 items-center gap-1">
          <Link href={`/stock/${row.ticker}#overview`} onClick={(event) => {
            // 別のタブで開く時（⌘・Ctrl・Shift・Alt・中ボタン）はこの画面を離れないので、位置を残さない（Codex 12/30）
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            window.sessionStorage.setItem(SCROLL_KEY, String(window.scrollY))
            const box = tableRef.current?.firstElementChild
            if (box instanceof HTMLElement && shownKey.current) window.sessionStorage.setItem(TABLE_SCROLL_KEY, JSON.stringify({ key: shownKey.current, top: box.scrollTop }))
          }} className="min-w-0 truncate font-bold text-[var(--color-brand-700)] hover:underline"><span className="font-mono">{row.ticker}</span> <span className="text-[var(--color-text-primary)]">{row.name}</span></Link>
          {/* 携帯の幅（640 未満）では、のぞき見の目とチャートを隠してコード・名前・理由だけにする（名前が 1 字しか見えなかった。オーナー 12/30）。銘柄の画面で使える */}
          <StockPreviewTrigger ticker={row.ticker} analysisDate={response?.asOf} context="screener" className="max-[640px]:hidden" />
          {/* 「理由を見る」は四角のアイコンだけ（1280 で銘柄名が切れた。オーナー 12/30）。乗せると title、読み上げは銘柄つきの名前 */}
          <button type="button" onClick={() => void toggleReason(row)} title="理由を見る" aria-label={`${row.ticker} ${row.name} の理由を見る`} className={`ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center border ${reasonOpen ? 'border-[var(--color-brand-700)] bg-[var(--color-brand-700)] text-white' : 'border-[var(--color-border-default)] bg-white text-[var(--color-brand-800)]'}`} aria-expanded={reasonOpen}><CircleHelp size={13} /></button>
        </span>
      },
    },
    {
      key: 'marketSegment', label: '市場', group: '市場・業種', sortKey: 'marketSegment', width: 'w-[112px]', className: 'truncate',
      title: (row) => row.marketSegment || undefined,
      cell: (row) => row.marketSegment
        ? <span className="rounded-[3px] border border-[var(--color-border-default)] px-[5px] text-[11px] leading-[17px] text-[var(--color-text-secondary)]">{row.marketSegment}</span>
        : '—',
    },
    text('sector17', '17業種', 'w-[128px]', 'text-[var(--color-text-secondary)]'),
    {
      key: 'sector33', label: '33業種', group: '市場・業種', sortKey: 'sector33', width: 'w-[112px]', className: 'truncate',
      title: (row) => row.sector33 || undefined,
      cell: (row) => row.sector33
        ? <Link href={`/sectors?view=structure&structureTaxonomy=33&structureGroup=${encodeURIComponent(row.sector33)}`} className="hover:underline">{row.sector33}</Link>
        : '—',
    },
    text('majorCategory', '60分類', 'w-[128px]', 'font-medium'),
    // 幅は StageCode size="sm" から決める（150px では 6 桁目が次の列に重なった。オーナー 12/30）: 四角 22px×6＋組の中 2px×3＋区切り 1px×2＋間 4px×4＝156px、
    // 欄の左右 8px×2 と右の罫線 1px で 173px。少し余して 180px
    { key: 'stage', label: 'ステージ 日｜週｜月', group: '状態', sortKey: 'stageCode', width: 'w-[180px]', cell: (row) => <StageCode stages={[row.dailyAStage, row.dailyBStage, row.weeklyAStage, row.weeklyBStage, row.monthlyAStage, row.monthlyBStage]} size="sm" className="align-middle" /> },
    {
      // 20 営業日前からの終値の線。線の両端は 20日騰落と同じ 2 日（どちらかの日の終値が無い銘柄は線も「—」。#204 の 7e1945f）。並べ替えない
      key: 'sparkline20d', label: '20日の値動き', group: '値動き', width: 'w-[104px]',
      cell: (row) => sparklines?.response !== response
        ? <span className="inline-block h-[24px] w-[92px]" aria-hidden="true" />
        : <Sparkline values={sparklines.series[row.ticker] ?? []} label={`${row.ticker} の20日の値動き`} width={92} height={24} emptyText={NO_VALUE} />,
    },
    { key: 'price', label: '終値', group: '値動き', sortKey: 'price', align: 'right', width: 'w-[84px]', className: 'font-mono', cell: (row) => formatPrice(row.price) },
    pct('change1d', '前日比'),
    pct('return20d', '20日騰落'),
    { key: 'volume', label: '出来高', group: '売買・規模', sortKey: 'volume', align: 'right', width: 'w-[80px]', className: 'font-mono', cell: (row) => formatLargeJp(row.volume) },
    { key: 'turnover', label: <span title="終値×出来高で代用">売買代金</span>, group: '売買・規模', sortKey: 'turnover', align: 'right', width: 'w-[84px]', className: 'font-mono', cell: (row) => formatLargeJp(row.turnover) },
    { key: 'marketCap', label: '時価総額', group: '売買・規模', sortKey: 'marketCap', align: 'right', width: 'w-[88px]', className: 'font-mono', cell: (row) => formatValue(row, 'marketCap') },
    // 確率 4 列（見本の案D の右端。日本株 従来テクニカルの表と同じ見せ方・同じ読み方）。20 日を先、10 日を後（12/30 オーナー）
    prob('probUp20', '上昇確率20日', 20, '#d9898a'),
    prob('probDown20', '下落確率20日', 20, '#7fa7d6'),
    prob('probUp10', '上昇確率10日', 10, '#d9898a', true),
    prob('probDown10', '下落確率10日', 10, '#7fa7d6'),
    ...visibleColumns.map((key): DataColumn<IntegratedScreeningResultRow> => {
      const definition = SCREENING_METRIC_MAP.get(key)!
      const numeric = definition.valueType !== 'text'
      return {
        // 見出しは折り返さないので、長い名前（9 字以上）の列は広げる（前の表は中身の幅で広がった）
        key, label: definition.label, group: '選んだ指標', sortKey: key, align: numeric ? 'right' : 'left', width: definition.label.length > 8 ? 'w-[152px]' : 'w-[112px]',
        className: numeric ? 'font-mono' : 'truncate', title: numeric ? undefined : (row) => formatValue(row, key),
        cell: (row) => formatValue(row, key),
      }
    }),
  ]
  const pageCount = response ? Math.max(1, Math.ceil(response.total / response.limit)) : 1

  return <div className="flex min-w-0 flex-col">
    <div className="flex min-w-0 flex-col gap-4">
      <section className="panel" aria-labelledby="integrated-screener-intent">
        <div className="panel-head">
          <div>
            <h2 id="integrated-screener-intent">何を探しますか</h2>
            <p>自然文またはプリセットから条件候補を作り、確認してから検索します。</p>
          </div>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); void generateNaturalProposal() }} className="border-b border-[var(--color-border-default)] px-3 py-2.5">
          <label htmlFor="natural-screener-query" className="mb-1.5 flex items-center gap-1 text-[12px] font-bold text-[var(--color-text-primary)]"><Sparkles size={13} className="text-[var(--color-brand-700)]" />どんな銘柄を探しますか？</label>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
            <input id="natural-screener-query" value={naturalQuery} onChange={(event) => setNaturalQuery(event.target.value)} maxLength={500}
              placeholder="例：ROEが高くて、割安で、週足構造が上向きの大型株"
              className="h-10 min-w-0 px-3 text-[13px]" />
            <button type="submit" disabled={!naturalQuery.trim() || naturalLoading} className="btn" data-variant="primary" data-size="lg">
              {naturalLoading ? <LoaderCircle size={13} className="animate-spin" /> : <Sparkles size={13} />}<span className="max-[480px]:hidden">条件候補を作る</span><span className="hidden max-[480px]:inline">候補化</span>
            </button>
          </div>
          {naturalError && <p className="mt-1.5 text-[10px] font-bold text-rose-700">{naturalError}</p>}
        </form>
        {naturalProposal && <div className="relative border-b border-[var(--color-border-soft)] bg-[var(--color-brand-50)] px-3 py-3" data-natural-language-proposal>
          <div className="flex items-start gap-2 pr-9">
            <div>
              <div className="flex items-center gap-1.5">
                <h3 className="text-[12px] font-black text-[var(--color-brand-900)]">{naturalProposal.conditions.length > 0 ? 'この条件で検索します' : '条件候補を作成できませんでした'}</h3>
                <span className="border border-[var(--color-border-default)] bg-white px-1.5 py-0.5 text-[9px] text-[var(--color-text-muted)]">{naturalProposal.source === 'openai' ? 'AI候補' : 'ローカル候補'}</span>
              </div>
              <p className="mt-0.5 text-[9px] text-[var(--color-text-muted)]">まだ検索は実行されていません。条件を確認・修正してください。</p>
            </div>
            <button type="button" onClick={() => { setNaturalProposal(null); setNaturalEditing(false) }} className="absolute right-3 top-2.5 inline-flex h-7 w-7 items-center justify-center border border-[var(--color-border-default)] bg-white" aria-label="条件候補を破棄"><X size={12} /></button>
          </div>
          {naturalProposal.conditions.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">
            {naturalProposal.conditions.map((condition) => <span key={condition.id} className="inline-flex min-h-7 items-center gap-1 border border-[var(--color-brand-300)] bg-white px-2 text-[10px] font-bold text-[var(--color-brand-900)]">
              {conditionSummary(condition)}
              <button type="button" onClick={() => setNaturalProposal((current) => current ? { ...current, conditions: current.conditions.filter((item) => item.id !== condition.id) } : current)} className="inline-flex h-5 w-5 items-center justify-center text-[var(--color-text-muted)]" aria-label={`${SCREENING_METRIC_MAP.get(condition.metric)?.label}候補を削除`}><X size={10} /></button>
            </span>)}
          </div>}
          {naturalProposal.assumptions.length > 0 && <div className="mt-2 border-l-2 border-sky-400 pl-2">
            <div className="text-[9px] font-black text-sky-900">曖昧語の推奨解釈</div>
            {naturalProposal.assumptions.map((assumption) => <p key={`${assumption.term}:${assumption.interpretation}`} className="mt-0.5 text-[10px] leading-4 text-[var(--color-text-secondary)]"><strong>{assumption.term}</strong> → {assumption.interpretation}</p>)}
          </div>}
          {naturalProposal.unsupportedConcepts.length > 0 && <div className="mt-2 border-l-2 border-amber-500 pl-2">
            <div className="text-[9px] font-black text-amber-900">条件化できない内容</div>
            {naturalProposal.unsupportedConcepts.map((item) => <p key={`${item.text}:${item.reason}`} className="mt-0.5 text-[10px] leading-4 text-amber-900"><strong>{item.text}</strong>：{item.reason}</p>)}
          </div>}
          {naturalProposal.clarificationQuestions.length > 0 && <div className="mt-2 border-l-2 border-[var(--color-border-strong)] pl-2">
            {naturalProposal.clarificationQuestions.map((question) => <p key={question} className="text-[10px] leading-5 text-[var(--color-text-secondary)]">確認：{question}</p>)}
          </div>}
          {naturalProposal.validationErrors.length > 0 && <p className="mt-2 text-[9px] font-bold text-amber-800">形式が正しくない候補 {naturalProposal.validationErrors.length}件を除外しました。</p>}
          {naturalEditing && naturalProposal.conditions.length > 0 && <div className="mt-2 grid gap-2 border-t border-[var(--color-border-default)] pt-2 lg:grid-cols-2">
            {naturalProposal.conditions.map((condition) => <ConditionEditor key={condition.id} condition={condition} response={response}
              onChange={(next) => setNaturalProposal((current) => current ? { ...current, conditions: current.conditions.map((item) => item.id === next.id ? next : item) } : current)}
              onRemove={() => setNaturalProposal((current) => current ? { ...current, conditions: current.conditions.filter((item) => item.id !== condition.id) } : current)} />)}
          </div>}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={applyNaturalProposal} disabled={naturalProposal.conditions.length === 0 || !naturalProposal.conditions.every(isCompleteScreeningCondition)} className="btn" data-variant="primary"><Search size={12} />この条件で検索</button>
            {naturalProposal.conditions.length > 0 && <button type="button" onClick={() => setNaturalEditing((current) => !current)} className="btn"><SlidersHorizontal size={12} />{naturalEditing ? '編集を閉じる' : '条件を編集'}</button>}
            <span className="ml-auto text-[9px] text-[var(--color-text-muted)]">候補生成 {naturalProposal.elapsedMs}ms</span>
          </div>
        </div>}
        <div className="grid grid-cols-5 gap-px bg-[var(--color-border-soft)] max-[900px]:grid-cols-3 max-[520px]:grid-cols-2">
          {SCREENING_PRESETS.map((preset) => <button key={preset.id} type="button" onClick={() => applyPreset(preset.id)} className="min-h-[56px] bg-white px-3 py-2 text-left hover:bg-[var(--color-brand-50)]">
            <span className="block text-[12px] font-bold text-[var(--color-brand-800)]">{preset.label}</span>
            <span className="mt-0.5 block text-[9px] leading-4 text-[var(--color-text-muted)]">{preset.description}</span>
          </button>)}
        </div>
      </section>

      <section className="panel" aria-label="検索条件">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <SlidersHorizontal size={15} className="shrink-0 text-[var(--color-brand-700)]" />
            <div className="min-w-0">
              <div className="text-[13px] font-bold text-[var(--color-text-primary)]">条件 {state.conditions.length}件</div>
              <div className="line-clamp-1 text-[10px] text-[var(--color-text-muted)]">{state.conditions.length > 0 ? state.conditions.map(conditionSummary).join(' / ') : '全銘柄から検索'}</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex h-8 items-center gap-1.5 text-[11px] font-semibold text-[var(--color-text-secondary)]">
              基準日<input type="date" value={state.asOf} onChange={(event) => setState((current) => ({ ...current, asOf: event.target.value, page: 0 }))} className="h-8 min-w-0 px-1.5 text-[12px] tabular-nums" />
            </label>
            <button type="button" onClick={() => setState(defaultState)} className="btn w-8 px-0" title="条件をリセット" aria-label="条件をリセット"><RotateCcw size={13} /></button>
            <button type="button" onClick={() => setConditionsOpen((current) => !current)} aria-expanded={conditionsOpen} className="btn" data-variant={conditionsOpen ? 'primary' : undefined}><Filter size={13} />条件を編集<ChevronDown size={12} className={conditionsOpen ? 'rotate-180' : ''} /></button>
          </div>
        </div>
        {conditionsOpen && <div className="border-t border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] p-3">
          <div className="grid gap-2 lg:grid-cols-2">
            {state.conditions.map((condition) => <ConditionEditor key={condition.id} condition={condition} response={response}
              onChange={(next) => setState((current) => ({ ...current, page: 0, conditions: current.conditions.map((item) => item.id === next.id ? next : item) }))}
              onRemove={() => setState((current) => ({ ...current, page: 0, conditions: current.conditions.filter((item) => item.id !== condition.id) }))} />)}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={() => addCondition()} className="btn"><Plus size={13} />条件を追加</button>
            <div className="flex items-center gap-1">
              <select onChange={(event) => {
                const screen = saved.find((item) => item.id === event.target.value)
                if (screen) setState({ ...screen.state, asOf: screen.state.asOf ?? '', page: 0 })
                event.currentTarget.value = ''
              }} defaultValue="" className="h-8 max-w-[180px] border border-[var(--color-border-default)] bg-white px-2 text-[11px]">
                <option value="">保存条件を開く</option>{saved.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <input value={saveName} onChange={(event) => setSaveName(event.target.value)} placeholder="条件名" className="h-8 w-32 border border-[var(--color-border-default)] bg-white px-2 text-[11px]" />
              <button type="button" onClick={() => void saveCurrent()} disabled={!saveName.trim() || saving || !state.conditions.every(isCompleteScreeningCondition)} className="inline-flex h-8 items-center gap-1 border border-[var(--color-border-default)] bg-white px-2 text-[11px] font-bold disabled:opacity-40">{saving ? <LoaderCircle size={12} className="animate-spin" /> : <Save size={12} />}保存</button>
            </div>
          </div>
        </div>}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--color-border-soft)] bg-white px-3 py-2 text-[10px]">
          <span className="font-bold text-[var(--color-text-secondary)]">24か月足 上昇終値ライン:</span>
          <Link href="/explore?mode=legacy&twoYearLine=confirmed" className="btn" data-size="sm">確定ラインあり</Link>
          <Link href="/explore?mode=legacy&twoYearLine=provisional" className="btn" data-size="sm">暫定ラインあり</Link>
          <Link href="/explore?mode=legacy&twoYearLine=either" className="btn" data-size="sm">いずれか</Link>
          <span className="text-[var(--color-text-muted)]">共通Line Registryで全銘柄をページ分割前に判定します。</span>
        </div>
      </section>

      <section className="panel" data-saved-screen-evaluations>
        <div className="panel-head">
          <div className="flex items-center gap-2">
            <History size={14} className="text-[var(--color-brand-700)]" />
            <div>
              <h2>保存条件の変化</h2>
              <p>日次更新後に当時の条件で再評価。初回は基準作成として「継続（STAY）」扱い</p>
            </div>
          </div>
          {savedLoading && <span className="inline-flex items-center gap-1 text-[10px] text-[var(--color-text-muted)]"><LoaderCircle size={12} className="animate-spin" />更新中</span>}
        </div>
        {savedError && <div className="border-b border-rose-200 bg-rose-50 px-3 py-2 text-[10px] text-rose-800">{savedError}</div>}
        <div className="grid gap-px bg-[var(--color-border-subtle)] lg:grid-cols-2">
          {saved.length === 0 && !savedLoading && !savedError && <div className="col-span-full bg-white px-3 py-4 text-center text-[10px] text-[var(--color-text-muted)]">条件を名前付き保存すると、日次更新後のNEW / STAY / OUTをここで追跡します。</div>}
          {saved.map((definition) => {
            const summary = definition.latestEvaluation
            const open = openSavedId === definition.id
            const fillLastRow = saved.length % 2 === 1 && saved[saved.length - 1]?.id === definition.id
            return <button key={definition.id} type="button" onClick={() => openSavedDefinition(definition)} className={`flex min-h-[58px] items-center gap-3 bg-white px-3 py-2 text-left hover:bg-sky-50/60 ${fillLastRow ? 'lg:col-span-2' : ''} ${open ? 'outline-2 -outline-offset-2 outline-[var(--color-brand-600)]' : ''}`} aria-expanded={open}>
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center border border-[var(--color-border-default)] bg-[var(--color-surface-muted)]"><Activity size={13} className="text-[var(--color-brand-700)]" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11px] font-black text-[var(--color-brand-900)]">{definition.name}</span>
                <span className="mt-0.5 block truncate text-[9px] text-[var(--color-text-muted)]">{summary ? `基準 ${summary.asOf}${summary.previousAsOf ? ` / 前回 ${summary.previousAsOf}` : ' / 初回基準'}` : '未評価'}</span>
              </span>
              {summary ? <span className="grid shrink-0 grid-cols-3 gap-2 text-center max-[480px]:gap-1">
                <span><strong className="block font-mono text-[13px] text-[var(--color-brand-900)]">{summary.matchedCount}</strong><small className="text-[8px] text-[var(--color-text-muted)]">今回</small></span>
                <span><strong className="block font-mono text-[13px] text-emerald-700">{summary.newCount}</strong><small className="text-[8px] text-[var(--color-text-muted)]">NEW</small></span>
                <span><strong className="block font-mono text-[13px] text-rose-700">{summary.outCount}</strong><small className="text-[8px] text-[var(--color-text-muted)]">OUT</small></span>
              </span> : <span className="shrink-0 text-[9px] font-bold text-amber-700">要評価</span>}
            </button>
          })}
        </div>
        {openSavedId && (() => {
          const definition = saved.find((item) => item.id === openSavedId)
          if (!definition) return null
          const selectedEvaluation = definition.history.find((item) => item.evaluationId === savedEvaluationId) ?? definition.latestEvaluation
          const counts: Record<SavedScreenEvaluationStatus, number> = {
            NEW: selectedEvaluation?.newCount ?? 0,
            STAY: selectedEvaluation?.stayCount ?? 0,
            OUT: selectedEvaluation?.outCount ?? 0,
          }
          return <div className="border-t-2 border-[var(--color-brand-600)] bg-[var(--color-surface-muted)]" data-saved-screen-detail>
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border-default)] px-3 py-2">
              <strong className="mr-auto text-[11px] text-[var(--color-brand-900)]">{definition.name}</strong>
              {definition.history.length > 0 && <label className="inline-flex h-7 items-center gap-1 border border-[var(--color-border-default)] bg-white px-1.5 text-[9px] font-bold">
                評価日<select value={selectedEvaluation?.evaluationId ?? ''} onChange={(event) => {
                  const evaluation = definition.history.find((item) => item.evaluationId === event.target.value)
                  if (!evaluation) return
                  const status: SavedScreenEvaluationStatus = evaluation.newCount > 0 ? 'NEW' : 'STAY'
                  setSavedEvaluationId(evaluation.evaluationId)
                  setSavedStatus(status)
                  void fetchSavedDetail(definition.id, status, evaluation.evaluationId, 0)
                }} className="bg-transparent text-[10px]">
                  {definition.history.map((item) => <option key={item.evaluationId} value={item.evaluationId}>{item.asOf}</option>)}
                </select>
              </label>}
              <button type="button" onClick={() => void evaluateSaved(definition.id)} disabled={evaluatingId != null} className="inline-flex h-7 items-center gap-1 border border-[var(--color-border-default)] bg-white px-2 text-[10px] font-bold disabled:opacity-40">{evaluatingId === definition.id ? <LoaderCircle size={11} className="animate-spin" /> : <RefreshCw size={11} />}再評価</button>
            </div>
            {selectedEvaluation ? <>
              <div className="grid grid-cols-3 border-b border-[var(--color-border-default)] bg-white">
                {(['NEW', 'STAY', 'OUT'] as SavedScreenEvaluationStatus[]).map((status) => <button key={status} type="button" onClick={() => selectSavedStatus(status)} className={`h-9 border-r border-[var(--color-border-default)] text-[10px] font-black last:border-r-0 ${savedStatus === status ? 'bg-[var(--color-brand-700)] text-white' : status === 'NEW' ? 'text-emerald-700' : status === 'OUT' ? 'text-rose-700' : 'text-[var(--color-text-secondary)]'}`}>{status} <span className="font-mono">{counts[status]}</span></button>)}
              </div>
              {savedDetailLoading && <div className="flex h-20 items-center justify-center gap-2 text-[10px] text-[var(--color-text-muted)]"><LoaderCircle size={13} className="animate-spin" />評価銘柄を取得中…</div>}
              {!savedDetailLoading && savedDetail && <div className="bg-white">
                {savedDetail.members.map((member) => {
                  const key = `${savedDetail.evaluation.evaluationId}:${member.ticker}`
                  const reasonOpen = openChangeReasonKey === key
                  return <Fragment key={member.ticker}>
                    <div className={`flex min-h-10 items-center gap-2 border-b border-[var(--color-border-subtle)] px-3 py-1.5 ${reasonOpen ? 'bg-sky-50/70' : ''}`}>
                      <span className={`w-10 shrink-0 text-[9px] font-black ${member.status === 'NEW' ? 'text-emerald-700' : member.status === 'OUT' ? 'text-rose-700' : 'text-[var(--color-text-muted)]'}`}>{member.status}</span>
                      <Link href={`/stock/${member.ticker}#overview`} className="min-w-0 flex-1 truncate text-[11px] font-black text-[var(--color-brand-800)] hover:underline">{member.ticker} {member.name}</Link>
                      {member.status !== 'STAY' && <button type="button" onClick={() => void toggleChangeReason(member.ticker)} className={`inline-flex h-6 shrink-0 items-center gap-1 border px-1.5 text-[9px] font-bold ${reasonOpen ? 'border-[var(--color-brand-700)] bg-[var(--color-brand-700)] text-white' : 'border-[var(--color-border-default)] bg-white text-[var(--color-brand-800)]'}`}><CircleHelp size={10} />理由を見る</button>}
                    </div>
                    {reasonOpen && <div className="border-b border-[var(--color-brand-200)] max-[640px]:hidden"><ChangeReasonPanel reason={changeReasonByKey[key] ?? null} loading={changeReasonLoadingKey === key} error={changeReasonErrorByKey[key] || null} /></div>}
                  </Fragment>
                })}
                {savedDetail.members.length === 0 && <div className="flex h-20 items-center justify-center text-[10px] text-[var(--color-text-muted)]">{savedStatus}に該当する銘柄はありません。</div>}
                {savedDetail.total > savedDetail.limit && <div className="flex items-center justify-between border-t border-[var(--color-border-default)] px-3 py-2 text-[9px] text-[var(--color-text-muted)]">
                  <span>{savedDetail.offset + 1}〜{Math.min(savedDetail.offset + savedDetail.members.length, savedDetail.total)}件 / 全{savedDetail.total.toLocaleString('ja-JP')}件</span>
                  <span className="flex gap-1">
                    <button type="button" disabled={savedOffset <= 0 || savedDetailLoading} onClick={() => void fetchSavedDetail(definition.id, savedStatus, savedDetail.evaluation.evaluationId, Math.max(0, savedOffset - savedDetail.limit))} className="h-6 border border-[var(--color-border-default)] bg-white px-2 font-bold disabled:opacity-35">前へ</button>
                    <button type="button" disabled={savedOffset + savedDetail.limit >= savedDetail.total || savedDetailLoading} onClick={() => void fetchSavedDetail(definition.id, savedStatus, savedDetail.evaluation.evaluationId, savedOffset + savedDetail.limit)} className="h-6 border border-[var(--color-border-default)] bg-white px-2 font-bold disabled:opacity-35">次へ</button>
                  </span>
                </div>}
              </div>}
            </> : <div className="flex h-20 items-center justify-center gap-3 text-[10px] text-[var(--color-text-muted)]"><span>まだ評価履歴がありません。</span><button type="button" onClick={() => void evaluateSaved(definition.id)} className="font-bold text-[var(--color-brand-700)] hover:underline">今すぐ基準を作成</button></div>}
          </div>
        })()}
      </section>

      <section className="panel" aria-labelledby="integrated-screener-results">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-2">
          <div className="flex items-baseline gap-2" aria-live="polite">
            <h2 id="integrated-screener-results" className="text-[13px] font-bold text-[var(--color-text-primary)]">検索結果</h2>
            <span className="text-[22px] font-bold leading-none tabular-nums text-[var(--color-text-primary)]">{loading || !response ? '—' : response.total.toLocaleString('ja-JP')}</span>
            <span className="text-[11px] text-[var(--color-text-muted)]">銘柄 / 母数 {response?.universe.toLocaleString('ja-JP') ?? '—'}</span>
            {loading && response && <LoaderCircle size={13} className="animate-spin text-[var(--color-text-tertiary)]" aria-label="更新中" />}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="hidden text-[10px] text-[var(--color-text-muted)] sm:inline">基準 {response?.asOf ?? '—'} / 構造 {response?.snapshotDate ?? '—'}</span>
            <button type="button" onClick={() => setColumnsOpen((current) => !current)} aria-expanded={columnsOpen} className="btn" data-variant={columnsOpen ? 'primary' : undefined}><Columns3 size={13} />表示列</button>
          </div>
        </div>
        {columnsOpen && <div className="flex flex-wrap gap-1.5 border-b border-[var(--color-border-soft)] bg-white p-3">
          {SCREENING_METRICS.filter((metric) => ['company', 'growth', 'quality', 'valuation', 'shareholder', 'structure'].includes(metric.category) && !FIXED_COLUMN_METRICS.has(metric.key)).map((metric) => {
            const selected = state.columns.includes(metric.key)
            return <label key={metric.key} className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-[4px] border px-2 text-[11px] ${selected ? 'border-[var(--color-brand-300)] bg-[var(--color-brand-50)] font-bold text-[var(--color-brand-800)]' : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-muted)]'}`}>
              <input type="checkbox" checked={selected} onChange={() => setState((current) => ({ ...current, columns: selected ? current.columns.filter((key) => key !== metric.key) : [...current.columns, metric.key] }))} />{metric.label}
            </label>
          })}
        </div>}
        {error && <div role="alert" className="m-3 rounded-[6px] border border-[#f0b8b8] bg-[var(--color-price-up-bg)] p-3 text-[12px] text-[var(--color-price-up-strong)]">{error}</div>}
        {latestDataPendingNotice(response) && <div role="status" data-latest-pending className="m-3 flex items-center gap-1.5 rounded-[6px] border border-amber-300 bg-amber-50 p-3 text-[12px] font-bold text-amber-800"><TriangleAlert size={14} />{latestDataPendingNotice(response)}</div>}
        {loading && !response && <div className="flex h-28 items-center justify-center gap-1.5 text-[11px] text-[var(--color-text-muted)]"><LoaderCircle size={14} className="animate-spin" />検索しています…</div>}
        {/* 0 件のときも見出しは出す（前の表と同じ）。最初の読み込みの間だけ表の代わりに「検索しています」 */}
        {response && <MlProbabilityNote probability={response.mlProbability ?? null} />}
        {response && <div ref={tableRef} data-integrated-screener-table>
          <DataTable
            caption="統合スクリーナーの結果"
            rows={response.rows}
            rowKey={(row) => row.ticker}
            columns={resultColumns}
            onSort={sortBy}
            sort={{ key: state.sort, dir: state.direction }}
            maxHeight="max-h-[72vh]"
            stickyFirst
            density="compact"
            expandedRow={(row) => {
              const reasonKey = reasonKeyFor(row.ticker)
              return openReasonKey === reasonKey
                ? <ReasonPanel reason={reasonByKey[reasonKey] ?? null} loading={reasonLoadingKey === reasonKey} error={reasonErrorByKey[reasonKey] || null} />
                : null
            }}
            expandedRowClassName="max-[640px]:hidden"
          />
        </div>}
        {!loading && response?.rows.length === 0 && <div className="flex h-28 items-center justify-center text-[11px] text-[var(--color-text-muted)]">条件に一致する銘柄はありません。</div>}
        {response && response.total > response.limit && <nav aria-label="ページ送り" className="flex items-center justify-between border-t border-[var(--color-border-soft)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[12px]">
          <span className="tabular-nums text-[var(--color-text-muted)]">{response.offset + 1}〜{Math.min(response.offset + response.rows.length, response.total)}件 / {response.total.toLocaleString('ja-JP')}件</span>
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={state.page <= 0 || loading} onClick={() => setState((current) => ({ ...current, page: Math.max(0, current.page - 1) }))} className="btn" data-size="sm">前へ</button>
            <span className="min-w-14 text-center font-mono tabular-nums">{Math.min(state.page + 1, pageCount)} / {pageCount}</span>
            <button type="button" disabled={state.page >= pageCount - 1 || loading} onClick={() => setState((current) => ({ ...current, page: Math.min(pageCount - 1, current.page + 1) }))} className="btn" data-size="sm">次へ</button>
          </div>
        </nav>}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-soft)] px-3 py-2 text-[11px] text-[var(--color-text-muted)]">
          <span>欠損・N/A・N/Mは0へ置き換えず、数値条件の対象外です。売買代金は終値×出来高で代用。</span>
          <span className="tabular-nums">応答 {response?.elapsedMs ?? '—'}ms{response?.cacheHit ? '（キャッシュ）' : ''}</span>
        </div>
      </section>
    </div>
    {openReasonKey && <div className="fixed inset-x-0 bottom-0 z-[70] hidden max-h-[74vh] overflow-y-auto border-t-2 border-[var(--color-brand-700)] bg-white shadow-2xl max-[640px]:block" data-screener-reason-sheet>
      <ReasonPanel reason={reasonByKey[openReasonKey] ?? null} loading={reasonLoadingKey === openReasonKey} error={reasonErrorByKey[openReasonKey] || null} onClose={() => setOpenReasonKey(null)} />
    </div>}
    {openChangeReasonKey && <div className="fixed inset-x-0 bottom-0 z-[71] hidden max-h-[78vh] overflow-y-auto border-t-2 border-[var(--color-brand-700)] bg-white shadow-2xl max-[640px]:block" data-saved-screen-change-reason-sheet>
      <ChangeReasonPanel reason={changeReasonByKey[openChangeReasonKey] ?? null} loading={changeReasonLoadingKey === openChangeReasonKey} error={changeReasonErrorByKey[openChangeReasonKey] || null} onClose={() => setOpenChangeReasonKey(null)} />
    </div>}
  </div>
}
