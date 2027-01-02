// 日経平均の詳しいページの材料。/api/indices/nk225/breakdown?date=YYYY-MM-DD（設計書 7-2 の道筋。indexId は今は nk225 だけ）
// 知らない引数は 400、知らない indexId は 404、no-store。係数・除数・日経のファイルの中身は返さない。
import { NextRequest, NextResponse } from 'next/server'
import { INDEX_BREAKDOWN_INDEX_ID } from '@/lib/index-breakdown/ddl'
import { NK225_DATE, getNk225Page } from '@/lib/server/nk225-page'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

const NO_STORE = { 'cache-control': 'no-store' }

export async function GET(request: NextRequest, { params }: { params: Promise<{ indexId: string }> }) {
  const { indexId } = await params
  if (indexId !== INDEX_BREAKDOWN_INDEX_ID) return NextResponse.json({ error: 'unknown_index' }, { status: 404, headers: NO_STORE })
  const search = request.nextUrl.searchParams
  for (const key of new Set(search.keys())) {
    if (key !== 'date') return NextResponse.json({ error: 'unknown_param', param: key }, { status: 400, headers: NO_STORE })
    if (search.getAll(key).length > 1) return NextResponse.json({ error: 'duplicate_param', param: key }, { status: 400, headers: NO_STORE })
  }
  const date = search.get('date')
  if (date !== null && !NK225_DATE.test(date)) return NextResponse.json({ error: 'invalid_date', param: 'date' }, { status: 400, headers: NO_STORE })
  try {
    return NextResponse.json(await getNk225Page(date), { headers: NO_STORE })
  } catch (error) {
    console.error('nk225 page read failed:', error)
    return NextResponse.json({ error: 'nk225_page_unavailable' }, { status: 500, headers: NO_STORE })
  }
}
