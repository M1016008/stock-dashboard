'use client'

// 「今日」の上の帯の「売買代金の下限」の金額の欄（億円・$M）。Enter か欄を離れたときに、
// 今の URL のこの市場の下限の名前 1 つだけを替えて移る。表示を決めるのは URL だけで、
// このブラウザに覚えるのは欄に入れておく文字だけ（売買候補の TurnoverTabs の覚えとは別の鍵）。

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { TURNOVER_INPUT_UNIT, type TurnoverMarket } from '@/lib/turnover-bands'
import { parseTurnoverFloor, TURNOVER_FLOOR_PARAM, turnoverFloorFromInput, turnoverFloorInputText, type TurnoverFloor } from '@/lib/turnover-floor'

const FLOOR_STORAGE_KEY = 'stockboard.turnover-floor.v1'

function readStoredText(): Partial<Record<TurnoverMarket, string>> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(FLOOR_STORAGE_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed as Partial<Record<TurnoverMarket, string>> : {}
  } catch {
    return {}
  }
}

export function TurnoverFloorInput({ floor }: { floor: TurnoverFloor }) {
  const router = useRouter()
  const { market } = floor
  const unit = TURNOVER_INPUT_UNIT[market]
  const [text, setText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [invalid, setInvalid] = useState(false)

  // 段が選ばれているときは空（見本どおり）。自分で入れた額のときだけ字を入れる（localStorage は描画の後に読む）
  const resetText = () => {
    setText(turnoverFloorInputText(market, floor.custom ? floor.min : null, readStoredText()[market]))
    setDirty(false)
    setInvalid(false)
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(resetText, [floor.custom, floor.min, market])

  const apply = () => {
    setDirty(false)
    const min = turnoverFloorFromInput(market, text)
    setInvalid(min == null)
    if (min == null) return
    try {
      window.localStorage.setItem(FLOOR_STORAGE_KEY, JSON.stringify({ ...readStoredText(), [market]: text.trim() }))
    } catch {
      // 覚えられなくても、この表示には使える
    }
    // 段と同じ額を入れたときは段になるので欄を空にする（段のまま額が変わらないと上の effect は走らない）
    setText(turnoverFloorInputText(market, parseTurnoverFloor(market, String(min)).custom ? min : null, text.trim()))
    const url = new URL(window.location.href)
    url.searchParams.set(TURNOVER_FLOOR_PARAM[market], String(min))
    // 同じ URL なら移らない（/today を描き直して DB を読み直さない）
    if (url.search === window.location.search) return
    router.push(`${url.pathname}${url.search}${url.hash}`, { scroll: false })
  }

  return (
    <form
      noValidate
      className="ml-1 inline-flex flex-wrap items-center gap-[3px]"
      onSubmit={(event) => {
        event.preventDefault()
        apply()
      }}
    >
      <input
        type="number"
        min={0}
        step={0.1}
        inputMode="decimal"
        value={text}
        placeholder="金額"
        aria-label={`売買代金の下限を入れる（${unit.label}）`}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          setText(event.target.value)
          setDirty(true)
        }}
        onBlur={() => {
          // 空にして離れたら、今の URL の額に戻す（欄が空なのに自分で入れた額が効いたままにしない）
          if (!dirty) return
          if (text.trim() === '') resetText()
          else apply()
        }}
        className={`h-[26px] w-[58px] rounded-[5px] border bg-white px-1.5 text-[12px] text-[var(--color-text-primary)] ${floor.custom
          ? 'border-[var(--color-brand-700)] outline outline-1 outline-[var(--color-brand-700)]'
          : 'border-[var(--color-border-default)]'}`}
      />
      <span className="text-[12px] text-[var(--color-text-tertiary)]">{unit.label}以上</span>
      {invalid && (
        <span role="alert" className="basis-full text-[11px] text-[var(--color-price-down)]">
          0 以上の数を入れてください（{unit.label}）
        </span>
      )}
    </form>
  )
}
