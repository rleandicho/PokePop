/**
 * Step 2 (rarely needed): learn the projection the scanner uses. LDA: keep the
 * directions that separate cards, drop those that move with glare, foil,
 * white balance, blur and sloppy framing. Writes public/scan/model.bin.
 * RETRAINING CHANGES EVERY FINGERPRINT: rebuild all indexes afterwards.
 */
import fs from 'node:fs'
import os from 'node:os'
import sharp from 'sharp'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { DIM, RAW, warp, features } from '../../src/lib/scan/core.js'
import { CACHE, fileFor } from './fetch-images.mjs'

const CARDS = 9000, AUG = 7
const rnd = (a, b) => a + Math.random() * (b - a)
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random())

function augment(card) {
  const W = 224, H = 288, ox = 32, oy = 32, d = new Float32Array(W * H * 3)
  const bg = [rnd(10, 245), rnd(10, 245), rnd(10, 245)], tex = rnd(0, 30)
  const gain = [0, 1, 2].map(() => rnd(0.75, 1.25)), g0 = rnd(0.55, 1.2), gam = rnd(0.7, 1.4), lift = rnd(0, 30)
  const sx = rnd(-0.35, 0.35), sy = rnd(-0.35, 0.35)
  const blobs = Array.from({ length: Math.random() < 0.6 ? 1 + (Math.random() * 2 | 0) : 0 }, () => ({ x: rnd(0, W), y: rnd(0, H), r: rnd(12, 60), e: rnd(0.4, 2.5), t: rnd(0, 3.14), a: rnd(40, 220) }))
  const foil = Math.random() < 0.5 ? { a: rnd(8, 45), fx: rnd(-0.06, 0.06), fy: rnd(-0.06, 0.06), p: rnd(0, 6) } : null
  for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 3) {
    const u = x - ox, v = y - oy, inside = u >= 0 && v >= 0 && u < 160 && v < 224
    const sh = g0 * (1 + sx * (x / W - 0.5) * 2 + sy * (y / H - 0.5) * 2)
    let gl = 0
    for (const b of blobs) {
      const c = Math.cos(b.t), s = Math.sin(b.t), X = (x - b.x) * c + (y - b.y) * s, Y = ((y - b.y) * c - (x - b.x) * s) * b.e
      gl += b.a * Math.exp(-(X * X + Y * Y) / (2 * b.r * b.r))
    }
    for (let c = 0; c < 3; c++) {
      let t = inside ? card[(v * 160 + u) * 3 + c] : bg[c] + tex * (Math.random() - 0.5)
      if (foil && inside) t += foil.a * Math.sin(foil.fx * x + foil.fy * y + foil.p + c * 2.1)
      d[o + c] = Math.min(255, Math.max(0, 255 * Math.pow(Math.max(0, t) / 255, gam) * gain[c] * sh + lift + gl))
    }
  }
  for (let n = Math.random() * 3 | 0; n > 0; n--) for (let i = W * 3 + 3; i < d.length - W * 3 - 3; i++) d[i] = (d[i - 3] + d[i + 3] + d[i - W * 3] + d[i + W * 3] + d[i]) / 5
  const s = 1 + gauss() * 0.018, dx = gauss() * 2.5, dy = gauss() * 2.5, j = () => gauss() * 1.8
  const L = ox + 80 - 80 * s + dx, Rr = ox + 80 + 80 * s + dx, T = oy + 112 - 112 * s + dy, B = oy + 112 + 112 * s + dy
  return features(warp({ data: d, width: W, height: H, channels: 3 }, [[L + j(), T + j()], [Rr + j(), T + j()], [Rr + j(), B + j()], [L + j(), B + j()]]))
}

if (!isMainThread) {
  const { ids } = workerData
  const Sw = new Float64Array(RAW * RAW), St = new Float64Array(RAW * RAW), sum = new Float64Array(RAW)
  const add = (S, v, w) => { for (let i = 0; i < RAW; i++) { const a = v[i] * w, r = i * RAW; for (let k = i; k < RAW; k++) S[r + k] += a * v[k] } }
  for (const id of ids) {
    const card = await sharp(fileFor(id)).removeAlpha().raw().toBuffer()
    const xs = Array.from({ length: AUG }, () => Float32Array.from(augment(card)))
    const m = new Float32Array(RAW)
    for (const x of xs) for (let i = 0; i < RAW; i++) m[i] += x[i] / AUG
    for (const x of xs) { for (let i = 0; i < RAW; i++) x[i] -= m[i]; add(Sw, x, 1 / AUG) }
    add(St, m, 1); for (let i = 0; i < RAW; i++) sum[i] += m[i]
  }
  parentPort.postMessage({ Sw, St, sum, n: ids.length })
} else {
  const t0 = Date.now(), log = m => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', m)
  const all = ['en', 'ja', 'zh'].flatMap(g => JSON.parse(fs.readFileSync(`${CACHE}/cards-${g}.json`))).map(c => c.id).filter(id => fs.existsSync(fileFor(id)))
  for (let i = all.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [all[i], all[j]] = [all[j], all[i]] }
  const ids = all.slice(0, CARDS), nw = Math.max(1, Math.min(14, os.cpus().length - 6))
  const parts = await Promise.all(Array.from({ length: nw }, (_, k) => new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { ids: ids.filter((_, i) => i % nw === k) } })
    w.on('message', ok); w.on('error', no)
  })))
  log('scatter done')
  const n = ids.length, D = RAW, Sw = new Float64Array(D * D), St = new Float64Array(D * D), mean = new Float64Array(D)
  for (const p of parts) { for (let i = 0; i < D * D; i++) { Sw[i] += p.Sw[i] / n; St[i] += p.St[i] / n } for (let i = 0; i < D; i++) mean[i] += p.sum[i] / n }
  let tr = 0
  for (let i = 0; i < D; i++) { for (let k = i; k < D; k++) { St[i * D + k] -= mean[i] * mean[k]; St[k * D + i] = St[i * D + k]; Sw[k * D + i] = Sw[i * D + k] } tr += Sw[i * D + i] / D }
  for (let i = 0; i < D; i++) Sw[i * D + i] += tr * 0.05
  // Cholesky Sw = L L^T, in place (lower)
  const L = Sw
  for (let j = 0; j < D; j++) for (let i = j; i < D; i++) {
    let s = L[i * D + j]
    for (let k = 0, a = i * D, b = j * D; k < j; k++) s -= L[a + k] * L[b + k]
    L[i * D + j] = i === j ? Math.sqrt(s) : s / L[j * D + j]
  }
  const fwd = v => { for (let i = 0; i < D; i++) { let s = v[i]; for (let k = 0; k < i; k++) s -= L[i * D + k] * v[k]; v[i] = s / L[i * D + i] } return v }
  const bwd = v => { for (let i = D - 1; i >= 0; i--) { const x = v[i] /= L[i * D + i]; for (let k = 0; k < i; k++) v[k] -= L[i * D + k] * x } return v }
  const mul = v => { const o = new Float64Array(D); for (let i = 0; i < D; i++) { let s = 0; for (let k = 0, r = i * D; k < D; k++) s += St[r + k] * v[k]; o[i] = s } return o }
  let Q = Array.from({ length: DIM + 24 }, () => Float64Array.from({ length: D }, gauss))
  let lam = []
  for (let it = 0; it < 40; it++) {
    if (it) Q = Q.map(q => fwd(mul(bwd(q.slice()))))
    lam = []
    for (let a = 0; a < Q.length; a++) {
      for (let pass = 0; pass < 2; pass++) for (let b = 0; b < a; b++) { let s = 0; for (let i = 0; i < D; i++) s += Q[a][i] * Q[b][i]; for (let i = 0; i < D; i++) Q[a][i] -= s * Q[b][i] }
      let s = 0; for (const x of Q[a]) s += x * x; s = Math.sqrt(s); lam.push(s)
      for (let i = 0; i < D; i++) Q[a][i] /= s
    }
  }
  log('eigen ' + [0, 1, 8, 32, 64, 127].map(i => lam[i].toFixed(1)))
  const proj = new Float32Array(DIM * D)
  // Shrink weak directions: signal/(signal+noise) weighting
  for (let d = 0; d < DIM; d++) { const v = bwd(Q[d].slice()), w = Math.sqrt(1 / (1 + lam[d])); for (let i = 0; i < D; i++) proj[d * D + i] = v[i] * w }
  fs.mkdirSync('public/scan', { recursive: true })
  fs.writeFileSync('public/scan/model.bin', Buffer.concat([Buffer.from(Float32Array.from(mean).buffer), Buffer.from(proj.buffer)]))
  log('wrote public/scan/model.bin')
}
