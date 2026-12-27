/** Runs the scanner off the main thread so the camera preview never stutters. */
import { DIM, RAW, makeIndex, recognize, verdict } from './core.js'

let manifest, model
const indexes = new Map()

async function get(url, opts) {
  const r = await fetch(url, opts)
  // Guard against the SPA rewrite answering a missing file with index.html
  if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw new Error(`Scanner data missing (${url})`)
  return r
}

async function load(group) {
  manifest ??= get('/scan/manifest.json', { cache: 'no-cache' }).then(r => r.json())
  const m = await manifest
  model ??= get(`/scan/model.bin?v=${m.model}`).then(r => r.arrayBuffer()).then(b => {
    const f = new Float32Array(b)
    return { mean: f.subarray(0, RAW), proj: f.subarray(RAW) }
  })
  if (!indexes.has(group)) {
    indexes.set(group, get(`/scan/${group}.bin?v=${m.groups[group].v}`).then(r => r.arrayBuffer()).then(b => {
      const n = new Uint32Array(b, 0, 1)[0]
      return makeIndex(new Int8Array(b, 4, n * DIM), new TextDecoder().decode(new Uint8Array(b, 4 + n * DIM)).split('\n'))
    }))
  }
  try {
    return { model: await model, index: await indexes.get(group) }
  } catch (e) {
    manifest = model = undefined; indexes.delete(group) // allow a retry
    throw e
  }
}

self.onmessage = async ({ data: { seq, group, image, guide } }) => {
  try {
    const { model, index } = await load(group)
    if (!image) return self.postMessage({ seq, ready: true, count: index.count })
    const { matches, quad } = recognize(model, index, { ...image, channels: 4 }, guide)
    self.postMessage({ seq, quad, ...verdict(index, matches) })
  } catch (e) {
    self.postMessage({ seq, error: e?.message || 'Scanner failed' })
  }
}
