// 日経平均の詳しいページ（見本 07b）。/indices/nk225?date=YYYY-MM-DD（date が無ければいちばん新しい日）。
// 取り込みの前もステージの図は固定の一覧で出す。係数・除数・日経のファイルの中身は出さない。
import type { Metadata } from 'next'
import { Nk225PageView } from '@/components/indices/nk225/Nk225PageView'
import { NK225_DATE, getNk225Page } from '@/lib/server/nk225-page'

export const metadata: Metadata = {
  title: '日経平均 — StockBoard',
  description: '日経平均の構成銘柄の動きとステージのつながりを、同じ日の 1 画面で見る',
}

export const dynamic = 'force-dynamic'

export default async function Nk225Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).date
  const date = typeof raw === 'string' && NK225_DATE.test(raw) ? raw : null
  return <Nk225PageView page={await getNk225Page(date)} />
}
