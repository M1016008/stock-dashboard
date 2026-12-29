// 米国株の Physics ML の注意書き（2026-12-28 オーナー）。
// 学習の行の選び方の直し（PR #212）が本番に入り、その後の最初の週次が済んだら、US_PHYSICS_NOTICE_ON を false にする。
// 文と、出す・出さないは、このファイルだけで決まる（呼び出しは app/us の 5 画面と UsMlDataStatus・UsPhysicalMomentumSection の観察プラン・個別銘柄のシナリオのタブ）。
export const US_PHYSICS_NOTICE_ON = true

export const US_PHYSICS_NOTICE_TEXT = {
  prediction: '学習データの選び方を直しています。参考として見てください。',
  signal: '売買候補の「物理ML」の根拠は、学習データの選び方を直しています。参考として見てください。',
  evaluation: '実際より良く出ている可能性があります。参考として見てください。',
} as const

export type UsPhysicsNoticeKind = keyof typeof US_PHYSICS_NOTICE_TEXT

export function UsPhysicsNotice({ kind, className = '' }: { kind: UsPhysicsNoticeKind; className?: string }) {
  if (!US_PHYSICS_NOTICE_ON) return null
  return (
    <p role="note" className={`m-0 text-[11px] font-semibold leading-4 text-amber-700 ${className}`}>
      {US_PHYSICS_NOTICE_TEXT[kind]}
    </p>
  )
}
