/**
 * Accuracy check on simulated phone photos.
 *   node scripts/scan-index/evaluate.mjs <folder of card images named {cardId}.webp> [level 0-2] [guide 0|1]
 * Use images from a DIFFERENT source than the catalog, or the result is flattering.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { makeIndex, recognize, DIM } from '../../src/lib/scan/core.js'
import { loadModel } from './build.mjs'
import { simPhoto } from './sim-photo.mjs'

export function loadIndex(g) {
  const b = fs.readFileSync(`public/scan/${g}.bin`), n = b.readUInt32LE(0)
  return makeIndex(new Int8Array(b.buffer.slice(b.byteOffset + 4, b.byteOffset + 4 + n * DIM)), b.subarray(4 + n * DIM).toString().split('\n'))
}
if (!isMainThread && workerData?.files) {
  const { files, level, guide } = workerData, model = loadModel(), index = loadIndex('en'), out = []
  for (const [file, seed] of files) {
    const img = await simPhoto(file, seed, level), t = performance.now()
    const r = recognize(model, index, img, guide ? img.guide : null)
    out.push({ id: decodeURIComponent(path.basename(file, '.webp')), ms: performance.now() - t, top: r.matches.map(m => [index.ids[m.row], +m.score.toFixed(3)]), quad: r.quad, truth: img.truth })
  }
  parentPort.postMessage(out)
} else if (process.argv[1]?.endsWith('evaluate.mjs')) {
  const [dir, level = '1', guide = '1'] = process.argv.slice(2)
  const files = fs.readdirSync(dir).map((f, i) => [path.join(dir, f), i])
  const nw = 8
  const res = (await Promise.all(Array.from({ length: nw }, (_, k) => new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { files: files.filter((_, i) => i % nw === k), level: +level, guide: +guide } })
    w.on('message', ok); w.on('error', no)
  })))).flat()
  const names = new Map(JSON.parse(fs.readFileSync('.cache/scan/cards-en.json')).map(c => [c.id, c.name]))
  const pct = f => (100 * res.filter(f).length / res.length).toFixed(1) + '%'
  const right = r => r.top[0]?.[0] === r.id, card = r => names.get(r.top[0]?.[0]) === names.get(r.id)
  const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)]
  console.log(`level ${level} guide ${guide} n=${res.length} | exact printing ${pct(right)} | right card name ${pct(card)} | in top 5 ${pct(r => r.top.slice(0, 5).some(t => t[0] === r.id))} | median ${q(res.map(r => r.ms), 0.5).toFixed(0)} ms`)
  console.log('  score when right: p5', q(res.filter(card).map(r => r.top[0][1]), 0.05), 'p50', q(res.filter(card).map(r => r.top[0][1]), 0.5), '| when wrong: p50', q(res.filter(r => !card(r)).map(r => r.top[0]?.[1] ?? 0), 0.5), 'p95', q(res.filter(r => !card(r)).map(r => r.top[0]?.[1] ?? 0), 0.95))
  if (process.env.OUT) fs.writeFileSync(process.env.OUT + `-${level}${guide}.json`, JSON.stringify(res))
}
