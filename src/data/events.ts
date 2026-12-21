// src/data/events.ts
// 参加イベントを KV から読む(静的化)。ソースは connpass と fortee.jp の2系統。
// KV への書き込みは scheduled ハンドラ経由 (Cron Triggers)。
// connpass は API v2 (APIキー必須)、fortee は公開ユーザーページ HTML スクレイピング。
// connpass のユーザーページは AWS WAF の JS チャレンジを返すようになり、
// 利用規約でも API 以外でのスクレイピングが禁止されているので API を使う。
//
// なぜ KV (repos.ts / writing.ts は Cache API なのに):
//   connpass API はキー単位のレート制限があり(フリープランで 100 リクエスト/日)、
//   HTML スクレイピングは RSS/Atom より重い。every-edge で取りに行くと
//   制限にも先方への負荷にも響く。一箇所(scheduled)で取って
//   グローバルな KV に置けば、各エッジは KV を読むだけで済む。
//   軽量な RSS/Atom (writing.ts) や API ピンポイント取得 (repos.ts) は
//   per-edge Cache API で十分なので使い分けている。
//
// 2系統を別 KV キーで持つ理由: 取得方法も upstream の障害特性も独立。
// 片方の取得が壊れても、もう片方はそのまま生かしたい。

import { decodeEntities, toDateStr } from '../lib/feed'

export type EventSource = 'connpass' | 'fortee'

export type EventItem = {
  title: string
  date: string  // YYYY-MM-DD
  url: string
  source: EventSource
}

const CONNPASS_KEY = 'events:connpass:v1'
const FORTEE_KEY = 'events:fortee:v1'
const LIMIT = 10
const CONNPASS_NICKNAME = 'mizzy'
const CONNPASS_PAGE = `https://connpass.com/user/${CONNPASS_NICKNAME}/`
const CONNPASS_API = 'https://connpass.com/api/v2/events/'
const USER_AGENT = 'Mozilla/5.0 (compatible; gosu.ke/1.0; +https://gosu.ke)'
const FORTEE_PAGE = 'https://fortee.jp/u/mizzy'
const FORTEE_ORIGIN = 'https://fortee.jp'
// fortee はプロポーザルを出しただけ(不採択・不参加)のイベントもユーザーページに並ぶが、
// HTML 上で参加有無を判別できない(チケットは外部販売のこともある)ので手で除外する。
const FORTEE_SKIP = new Set(['/dai-kichijojipm-2026'])

// connpass API v2 のイベント(使う項目だけ)。
type ConnpassEvent = {
  title: string
  url: string
  started_at: string  // ISO 8601 (+09:00)
  open_status: string // preopen | open | close | cancelled
}

// 開催中止の回は除外。自分がキャンセルした回は nickname 検索に出てこない。
const parseConnpass = (json: unknown): EventItem[] => {
  const events = (json as { events?: ConnpassEvent[] })?.events
  if (!Array.isArray(events)) return []
  return events
    .filter((e) => e.open_status !== 'cancelled')
    .map((e) => ({ title: e.title, url: e.url, date: toDateStr(e.started_at), source: 'connpass' as const }))
}

// fortee の period は "2026/07/24 〜 07/25" (start のみ年月日, end は月日) や
// "2025/11/08 〜 11/08" のような表記。開始日だけ取って YYYY-MM-DD に正規化する。
const parseFortee = (html: string): EventItem[] => {
  const items: EventItem[] = []
  const blockRe = /<li class="conference[^"]*"[\s\S]*?<\/li>/g
  for (const block of html.match(blockRe) ?? []) {
    const titleMatch = block.match(/<h2 class="title"><a href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/)
    const periodMatch = block.match(/<div class="period">\s*([0-9]{4}\/[0-9]{2}\/[0-9]{2})/)
    if (!titleMatch || !periodMatch) continue
    const href = decodeEntities(titleMatch[1])
    if (FORTEE_SKIP.has(href)) continue
    const url = href.startsWith('http') ? href : `${FORTEE_ORIGIN}${href}`
    const title = decodeEntities(titleMatch[2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim())
    const date = toDateStr(periodMatch[1].replace(/\//g, '-'))
    items.push({ title, url, date, source: 'fortee' })
  }
  return items
}

const fallback: EventItem[] = [
  { title: 'connpass.com/user/mizzy', date: '', url: CONNPASS_PAGE, source: 'connpass' },
]

const readKey = async (kv: KVNamespace, key: string): Promise<EventItem[]> => {
  try {
    const data = await kv.get<EventItem[]>(key, 'json')
    if (Array.isArray(data)) return data
  } catch {
    // ignore
  }
  return []
}

// 【暫定】connpass のユーザーページが AWS WAF のチャレンジを返し、スクレイパーが 0 件になって
// KV が古いまま止まっているため、API キーが届くまで connpass 分は手で持つ。
// KV の connpass キーは読まないので、壊れたスクレイパーが表示に影響することはない。
// キーが届いて API v2 版 (PR #22) を有効にしたら、このブロックを消して readKey に戻す。
const CONNPASS_MANUAL: EventItem[] = [
  { date: '2027-02-13', title: 'SRE NEXT mini in Hiroshima 2027', url: 'https://sre-lounge.connpass.com/event/410624/', source: 'connpass' },
  { date: '2027-02-06', title: 'Kanagawa.pm #1', url: 'https://kanagawapm.connpass.com/event/410635/', source: 'connpass' },
  { date: '2027-01-30', title: '湘.なんか #8', url: 'https://shonanka.connpass.com/event/415679/', source: 'connpass' },
  { date: '2027-01-08', title: 'BuriKaigi 2027', url: 'https://toyama-eng.connpass.com/event/411004/', source: 'connpass' },
  { date: '2026-12-20', title: 'Hachioji.pm 2026忘年', url: 'https://hachiojipm.connpass.com/event/415536/', source: 'connpass' },
  { date: '2026-12-12', title: '町田.pm 忘年会 2026', url: 'https://machidapm.connpass.com/event/410602/', source: 'connpass' },
  { date: '2026-12-12', title: '町田.pm 忘年会 2026', url: 'https://connpass.com/event/410598/', source: 'connpass' },
  { date: '2026-12-12', title: '町田.pm#10', url: 'https://machidapm.connpass.com/event/410596/', source: 'connpass' },
  { date: '2026-12-10', title: '【招待制】ファインディ感謝祭2026 〜今年がんばっていること発表会〜', url: 'https://findy.connpass.com/event/412829/', source: 'connpass' },
  { date: '2026-12-05', title: '湘.なんか #7', url: 'https://shonanka.connpass.com/event/408918/', source: 'connpass' },
]

export const getEvents = async (kv?: KVNamespace): Promise<EventItem[]> => {
  if (!kv) return fallback
  const [connpass, fortee] = await Promise.all([
    CONNPASS_MANUAL, // 暫定: 本来は readKey(kv, CONNPASS_KEY)
    readKey(kv, FORTEE_KEY),
  ])
  const merged = [...connpass, ...fortee]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, LIMIT)
  return merged.length ? merged : fallback
}

// scheduled ハンドラから呼び出す書き込み専用関数。
// 取得やパースに失敗したら KV は前回の値のまま残すが、黙って古いデータを出し続けないよう
// 例外にして Workers のログに残す(connpass が WAF チャレンジを返した時はこれが無くて気付けなかった)。
const ingestSource = async (
  kv: KVNamespace,
  key: string,
  req: Request,
  parse: (res: Response) => Promise<EventItem[]>,
): Promise<void> => {
  const res = await fetch(req)
  if (res.status !== 200) throw new Error(`${key}: ${req.url} returned HTTP ${res.status}`)
  const items = (await parse(res)).slice(0, LIMIT)
  if (!items.length) throw new Error(`${key}: no events parsed from ${req.url}`)
  await kv.put(key, JSON.stringify(items))
}

export const ingestEvents = async (kv: KVNamespace, connpassApiKey: string): Promise<void> => {
  const results = await Promise.allSettled([
    // 中止回を除いても LIMIT 件残るよう多めに取る(1 リクエストなのでレート制限には影響しない)
    ingestSource(
      kv,
      CONNPASS_KEY,
      new Request(`${CONNPASS_API}?nickname=${CONNPASS_NICKNAME}&order=2&count=${LIMIT * 2}`, {
        // User-Agent が無いと connpass 手前の WAF で 403 になる
        headers: { 'User-Agent': USER_AGENT, 'X-API-Key': connpassApiKey, Accept: 'application/json' },
      }),
      async (res) => parseConnpass(await res.json()),
    ),
    ingestSource(
      kv,
      FORTEE_KEY,
      new Request(FORTEE_PAGE, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } }),
      async (res) => parseFortee(await res.text()),
    ),
  ])
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []))
  if (errors.length) throw new Error(`ingestEvents failed: ${errors.join('; ')}`)
}
