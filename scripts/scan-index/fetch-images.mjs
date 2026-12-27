/**
 * Image download helpers. Run directly, it caches every card image in .cache/scan
 * (gitignored, ~600 MB), which only train.mjs and evaluate.mjs need:
 *   node scripts/scan-index/fetch-images.mjs
 */
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

export const CACHE = '.cache/scan'
export const GROUPS = { en: ['en'], ja: ['ja'], zh: ['zh-tw', 'zh-cn', 'zh'] }
export const fileFor = id => path.join(CACHE, 'img', encodeURIComponent(id) + '.jpg')
const PER_HOST = 12

export async function loadCards(langs) {
  const base = process.env.VITE_SUPABASE_URL, key = process.env.VITE_SUPABASE_ANON_KEY
  const cols = 'id,name,english_name,number,set_id,set_name,release_date,card_language,image_small,image_large'
  const out = []
  for (let last = ''; ;) {
    const u = `${base}/rest/v1/tcg_cards?select=${cols}&card_language=in.(${langs})&order=id&limit=1000${last ? `&id=gt.${encodeURIComponent(`"${last}"`).replace(/%22/g, '')}` : ''}`
    const r = await fetch(u, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
    if (!r.ok) throw new Error(`cards query ${r.status}: ${await r.text()}`)
    const rows = await r.json()
    out.push(...rows)
    if (rows.length < 1000) return out
    last = rows.at(-1).id
  }
}

/** Download a card image as a 160x224 JPEG: { jpeg } or { why }. */
export async function thumbnail(card) {
  let why = 'no-url'
  for (const url of new Set([card.image_small, card.image_large].filter(Boolean))) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
        if (!r.ok) {
          why = `http-${r.status}`
          if (r.status !== 429 && r.status < 500) break
          await new Promise(s => setTimeout(s, 1500 * (attempt + 1)))
          continue
        }
        const img = sharp(Buffer.from(await r.arrayBuffer())).flatten({ background: '#808080' })
        const { width, height } = await img.metadata()
        if (height < width) { why = 'landscape'; break }
        return { jpeg: await img.resize(160, 224, { fit: 'fill' }).jpeg({ quality: 92 }).toBuffer() }
      } catch (e) { why = e.name }
    }
  }
  return { why }
}

/** Run job(card) for all cards, at most PER_HOST at a time per image host. */
export async function perHost(cards, job) {
  const hosts = new Map()
  for (const c of cards) {
    const h = (c.image_small ?? c.image_large ?? 'x//none').split('/')[2]
    if (!hosts.has(h)) hosts.set(h, [])
    hosts.get(h).push(c)
  }
  await Promise.all([...hosts].map(([host, list]) => {
    let i = 0
    return Promise.all(Array.from({ length: PER_HOST }, async () => { while (i < list.length) await job(list[i++], host) }))
  }))
}

if (process.argv[1]?.endsWith('fetch-images.mjs')) {
  fs.mkdirSync(path.join(CACHE, 'img'), { recursive: true })
  const lists = await Promise.all(Object.keys(GROUPS).map(async g => {
    const cards = await loadCards(GROUPS[g])
    fs.writeFileSync(path.join(CACHE, `cards-${g}.json`), JSON.stringify(cards))
    return cards
  }))
  const tally = {}
  await perHost(lists.flat(), async (card, host) => {
    let why = 'cached'
    if (!fs.existsSync(fileFor(card.id))) {
      const t = await thumbnail(card)
      if (t.jpeg) fs.writeFileSync(fileFor(card.id), t.jpeg)
      why = t.why ?? 'ok'
    }
    tally[`${host}:${why}`] = (tally[`${host}:${why}`] ?? 0) + 1
  })
  console.log(tally)
}
