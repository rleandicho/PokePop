#!/usr/bin/env node
/**
 * PokePop – 30th Celebration (me55) + Classic Collection (me55c) image backfill
 *
 * TCGDex only has scans for me55 001–104. Cards 105–158 and all 30 Classic Collection
 * cards return HTTP 503 (20-byte body), which renders as blank cards in the grid.
 *
 * This scrapes the PkmnCards set page (https://pkmncards.com/set/30th-celebration/),
 * matches each card to our row BY NAME (PkmnCards' Classic Collection filenames do NOT
 * follow our numbering — e.g. me5-5c_en_007 is Lugia, our me55c-007 is Sneasel), then
 * downloads the scans and self-hosts them in Supabase Storage (bucket: card-images, folder
 * 30th/) so the app never depends on a third-party CDN staying up or allowing hotlinks.
 *
 * Only rows whose current TCGDex image is dead are touched (pass --all to redo every row).
 *
 * Dry run (default — prints the mapping, downloads nothing, writes nothing):
 *   node scripts/source-30th-celebration-images.mjs
 *
 * Apply (needs SUPABASE_SERVICE_ROLE_KEY for the Storage upload):
 *   node scripts/source-30th-celebration-images.mjs --apply
 *
 * Afterwards:
 *   node scripts/verify-card-images.mjs --set me55
 *   node scripts/verify-card-images.mjs --set me55c
 */

import './scan-index/after-import.mjs?needs=--apply'
import fs                from 'fs'
import path              from 'path'
import { fileURLToPath } from 'url'
import { createClient }  from '@supabase/supabase-js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const envPath   = path.resolve(__dirname, '..', '.env')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([^#=\s]+)\s*=\s*(.+)$/)
    if (m) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
}

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY
const READ_KEY     = SERVICE_KEY || process.env.VITE_SUPABASE_ANON_KEY
if (!SUPABASE_URL || !READ_KEY) { console.error('ERROR: Missing Supabase credentials in .env'); process.exit(1) }

const apply = process.argv.includes('--apply')
const redoAll = process.argv.includes('--all')

// Without the service-role key the card-images bucket still accepts NEW uploads (public INSERT
// policy) but RLS blocks tcg_cards updates. In that case the UPDATE statements are printed at the
// end so they can be run in the Supabase SQL editor — never silently reported as done.
const supabase = createClient(SUPABASE_URL, READ_KEY, { auth: { persistSession: false } })
const pendingSql = []

const SET_URL   = 'https://pkmncards.com/set/30th-celebration/'
const BUCKET    = 'card-images'
const FOLDER    = '30th'
const MIN_BYTES = 20_000                     // matches verify-card-images.mjs
const UA        = 'PokePop-ImageBackfill/1.0 (+https://poke-pop.vercel.app)'
const sleep     = ms => new Promise(r => setTimeout(r, ms))

const decode = s => s
  .replace(/&#0*38;|&amp;/g, '&').replace(/&#0*39;|&#8217;|&#8216;/g, "'").replace(/&#8211;/g, '-')
const norm = s => decode(s).toLowerCase()
  .replace(/♀/g, 'female').replace(/♂/g, 'male').replace(/é/g, 'e')
  .replace(/[^a-z0-9]+/g, ' ').trim()

// ── 1. Scrape PkmnCards ───────────────────────────────────────────────────────
async function scrapePkmnCards() {
  const res = await fetch(SET_URL, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`PkmnCards HTTP ${res.status}`)
  const html = await res.text()
  const cards = []
  for (const art of html.split('<article class="type-pkmn_card').slice(1)) {
    const t = art.match(/title="([^"]+?) · 30th Celebration \(30C\) #(\S+?)"/)
    const f = art.match(/uploads\/(me5-5c?)_en_(\d+)_std\.jpg"/)
    if (!t || !f) continue
    const base = `https://pkmncards.com/wp-content/uploads/${f[1]}_en_${f[2]}_std`
    cards.push({
      name: decode(t[1]), pkNum: parseInt(t[2], 10) || 0,
      group: f[1] === 'me5-5c' ? 'me55c' : 'me55', fileNum: parseInt(f[2], 10),
      large: `${base}.jpg`, small: `${base}-312x436.jpg`,
    })
  }
  return cards
}

// ── 2. Match to our rows ──────────────────────────────────────────────────────
function matchCards(dbRows, pk) {
  const matches = [], problems = []
  for (const setId of ['me55', 'me55c']) {
    const pool = pk.filter(p => p.group === setId).sort((a, b) => a.pkNum - b.pkNum || a.fileNum - b.fileNum)
    const rows = dbRows.filter(r => r.set_id === setId).sort((a, b) => a.number.localeCompare(b.number))
    for (const row of rows) {
      // Main set numbering lines up with PkmnCards' file number; classic does not, so name-match.
      let idx = setId === 'me55'
        ? pool.findIndex(p => p.fileNum === parseInt(row.number, 10) && norm(p.name) === norm(row.name))
        : pool.findIndex(p => norm(p.name) === norm(row.name))
      // Tolerate a suffix PkmnCards adds that our row lacks (e.g. "Palkia" vs "Palkia LV.X"), only if unambiguous
      if (idx < 0) {
        const cands = pool.map((p, i) => [p, i]).filter(([p]) => norm(p.name).startsWith(norm(row.name) + ' '))
        if (cands.length === 1) idx = cands[0][1]
      }
      if (idx < 0) { problems.push(`${row.id} "${row.name}" → no PkmnCards match`); continue }
      matches.push({ row, card: pool.splice(idx, 1)[0] })
    }
    for (const p of pool) problems.push(`${setId}: unused PkmnCards entry "${p.name}" #${p.pkNum}`)
  }
  return { matches, problems }
}

// ── 3. Is our current image dead? ─────────────────────────────────────────────
async function isDead(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA } })
    const bytes = parseInt(r.headers.get('content-length') ?? '0', 10)
    return r.status !== 200 || !(r.headers.get('content-type') ?? '').startsWith('image/') || bytes < 2000
  } catch { return true }
}

async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: SET_URL } })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 2000 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error(`Not a JPEG (${buf.length}B): ${url}`)
  return buf
}

async function upload(storagePath, buf) {
  // upsert needs an UPDATE policy on storage.objects, which only the service role has
  const { error } = await supabase.storage.from(BUCKET).upload(storagePath, buf, { contentType: 'image/jpeg', upsert: Boolean(SERVICE_KEY) })
  if (error && !/already exists/i.test(error.message)) throw new Error(`Upload failed: ${error.message}`)
  return supabase.storage.from(BUCKET).getPublicUrl(storagePath).data.publicUrl
}

// ── Main ──────────────────────────────────────────────────────────────────────
console.log(`PokePop – 30th Celebration image backfill (${apply ? 'APPLY' : 'dry run'})\n`)

const { data: dbRows, error } = await supabase
  .from('tcg_cards').select('id, name, number, set_id, image_small')
  .in('set_id', ['me55', 'me55c']).limit(500)
if (error) { console.error(error.message); process.exit(1) }

const pk = await scrapePkmnCards()
console.log(`PkmnCards: ${pk.length} cards scraped; DB: ${dbRows.length} rows`)

const { matches, problems } = matchCards(dbRows, pk)
console.log(`Matched ${matches.length}/${dbRows.length}`)
for (const p of problems) console.log(`  ⚠ ${p}`)

// Decide which rows actually need work
const todo = []
for (let i = 0; i < matches.length; i += 12) {
  await Promise.all(matches.slice(i, i + 12).map(async m => {
    if (redoAll || await isDead(m.row.image_small)) todo.push(m)
  }))
}
todo.sort((a, b) => a.row.id.localeCompare(b.row.id))
console.log(`${todo.length} rows have a dead/blank image${redoAll ? ' (--all)' : ''}\n`)

let ok = 0, failed = 0
for (const { row, card } of todo) {
  const label = `${row.id.padEnd(9)} ${row.name.padEnd(28)} ← ${card.large.split('/').pop()} (#${card.pkNum})`
  if (!apply) { console.log(`  ${label}`); continue }
  try {
    const large = await download(card.large)
    if (large.length < MIN_BYTES) throw new Error(`Too small (${large.length}B)`)
    let small = large
    try { small = await download(card.small) } catch { /* fall back to the full-size scan */ }
    const largeUrl = await upload(`${FOLDER}/${row.id}.jpg`, large)
    const smallUrl = small === large ? largeUrl : await upload(`${FOLDER}/${row.id}_sm.jpg`, small)
    const { data: changed, error: upErr } = await supabase
      .from('tcg_cards').update({ image_small: smallUrl, image_large: largeUrl }).eq('id', row.id).select('id')
    if (upErr) throw new Error(`DB update failed: ${upErr.message}`)
    if (!changed?.length) {
      // RLS filtered the update to 0 rows (no service key) — keep the SQL instead of claiming success
      pendingSql.push(`update tcg_cards set image_small = '${smallUrl}', image_large = '${largeUrl}' where id = '${row.id}';`)
      console.log(`  ↑ ${label}  (uploaded; DB row NOT updated — see SQL below)`)
    } else {
      console.log(`  ✓ ${label}`)
    }
    ok++
  } catch (err) {
    console.log(`  ✗ ${label}\n      ${err.message}`)
    failed++
  }
  await sleep(400)   // be polite to PkmnCards
}

console.log(apply ? `\nDone: ${ok} processed, ${failed} failed.` : '\nDry run only — re-run with --apply to download, upload and update.')
if (pendingSql.length) {
  console.log(`\n-- ${pendingSql.length} rows still need updating (no SUPABASE_SERVICE_ROLE_KEY). Run in the Supabase SQL editor:`)
  console.log(pendingSql.join('\n'))
}
if (failed) process.exitCode = 1
