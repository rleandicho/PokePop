/**
 * Brings public/scan/*.bin in line with the tcg_cards table. Only new cards and
 * cards whose image URL changed are downloaded, so it takes seconds after an
 * import and does nothing when nothing changed.
 *
 *   npm run build-scan-index              # also runs by itself after imports
 *   npm run build-scan-index -- --retry   # retry every image that failed before
 *   npm run build-scan-index -- --full    # redo everything (automatic after train.mjs)
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import sharp from 'sharp'
import { isMainThread } from 'node:worker_threads'
import { DIM, RAW, fingerprint } from '../../src/lib/scan/core.js'
import { GROUPS, fileFor, loadCards, perHost, thumbnail } from './fetch-images.mjs'

const OUT = 'public/scan'
const STATE = 'scripts/scan-index/sources.json' // card id -> hash of its image URLs; "!" = image failed
const RETRY_DAYS = 120                          // new sets often get their images late

export function loadModel(buf = fs.readFileSync(`${OUT}/model.bin`)) {
  const f = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  return { mean: f.subarray(0, RAW), proj: f.subarray(RAW) }
}
const hash = (b, n = 10) => crypto.createHash('sha1').update(b).digest('hex').slice(0, n)
const source = c => hash(`${c.image_small ?? ''} ${c.image_large ?? ''}`, 8)
const readJson = (f, fallback) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fallback)

function readBin(file) {
  const vecs = new Map()
  if (!fs.existsSync(file)) return vecs
  const b = fs.readFileSync(file), n = b.readUInt32LE(0)
  b.subarray(4 + n * DIM).toString().split('\n').forEach((id, r) => vecs.set(id, b.subarray(4 + r * DIM, 4 + (r + 1) * DIM)))
  return vecs
}

async function vectorFor(model, jpeg) {
  const data = await sharp(jpeg).removeAlpha().raw().toBuffer()
  const fp = fingerprint(model, { data, width: 160, height: 224, channels: 3 }, [[0, 0], [160, 0], [160, 224], [0, 224]])
  const m = 127 / Math.max(...fp.map(Math.abs))
  return Buffer.from(Int8Array.from(fp, x => Math.round(x * m)).buffer)
}

async function main() {
  const model = loadModel(), modelHash = hash(fs.readFileSync(`${OUT}/model.bin`))
  const before = readJson(`${OUT}/manifest.json`, { groups: {} }), oldState = readJson(STATE, {})
  const full = process.argv.includes('--full') || before.model !== modelHash
  const retryAll = process.argv.includes('--retry')
  const recent = new Date(Date.now() - RETRY_DAYS * 864e5).toISOString().slice(0, 10)

  const state = {}, manifest = { dim: DIM, model: modelHash, groups: {} }, writes = []
  let added = 0, failed = 0, removed = 0
  const names = Object.keys(GROUPS), lists = await Promise.all(names.map(g => loadCards(GROUPS[g])))
  for (const [k, g] of names.entries()) {
    const cards = lists[k], old = readBin(`${OUT}/${g}.bin`), vecs = new Map()
    const todo = []
    for (const c of cards) {
      const was = oldState[c.id], now = source(c)
      if (old.has(c.id) && !full) vecs.set(c.id, old.get(c.id)) // kept even if a changed URL fails to load
      if (!full && was === now && old.has(c.id)) { state[c.id] = was; continue }
      if (was === '!' + now && !full && !retryAll && !(c.release_date > recent)) { state[c.id] = was; continue }
      todo.push(c)
    }
    await perHost(todo, async c => {
      const cached = full && fs.existsSync(fileFor(c.id)) ? fs.readFileSync(fileFor(c.id)) : null
      const { jpeg } = cached ? { jpeg: cached } : await thumbnail(c)
      if (jpeg) { vecs.set(c.id, await vectorFor(model, jpeg)); state[c.id] = source(c); added++ }
      else { state[c.id] = '!' + source(c); failed++ }
    })
    const ids = cards.map(c => c.id).filter(id => vecs.has(id))
    const kept = new Set(ids), gone = [...old.keys()].filter(id => !kept.has(id)).length
    if (gone > Math.max(50, old.size * 0.05)) throw new Error(`${gone} of ${old.size} ${g} cards would disappear from the scanner. Refusing to write; check the tcg_cards table.`)
    removed += gone
    // [uint32 count][count*DIM int8][ids joined by \n]
    const bin = Buffer.concat([Buffer.from(Uint32Array.of(ids.length).buffer), ...ids.map(id => vecs.get(id)), Buffer.from(ids.join('\n'))])
    manifest.groups[g] = { count: ids.length, bytes: bin.length, v: hash(bin) }
    if (manifest.groups[g].v !== before.groups[g]?.v) writes.push([`${OUT}/${g}.bin`, bin])
  }
  for (const [file, bin] of writes) fs.writeFileSync(file, bin)
  fs.writeFileSync(STATE, JSON.stringify(state, Object.keys(state).sort(), 0).replace(/,/g, ',\n') + '\n')
  fs.writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest))
  console.log(`Scanner: ${added} cards added or updated, ${removed} removed, ${failed} without a usable image. Knows ${names.map(g => `${manifest.groups[g].count} ${g}`).join(', ')}.`)
  console.log(writes.length ? 'Commit and push public/scan and scripts/scan-index/sources.json to put this live.' : 'Scanner data was already up to date.')
}

if (isMainThread && process.argv[1]?.endsWith('build.mjs')) await main()
