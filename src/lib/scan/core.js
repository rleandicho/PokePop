/**
 * Card scanner core: pure functions, no DOM. Shared by the browser worker and
 * scripts/scan-index/* so a card is fingerprinted identically in both places.
 *
 * How a scan works:
 *   1. detectQuads()   propose card outlines in the photo (Hough lines).
 *   2. fingerprint()   straighten each outline and reduce it to DIM numbers.
 *   3. search()        nearest catalog fingerprints by cosine similarity.
 * A wrong outline simply matches nothing well, so recognition picks the outline.
 */
export const GW = 24, GH = 32            // luminance grid
export const RAW = GW * GH + 2 * (GW / 2) * (GH / 2)
export const DIM = 128
export const CARD_ASPECT = 63 / 88
const OS = 4                             // samples per grid cell, each axis
const SW = GW * OS, SH = GH * OS

// ── Geometry ────────────────────────────────────────────────────────────────
/** Homography taking the unit square to quad [tl, tr, br, bl] of [x, y]. */
export function homography([p0, p1, p2, p3]) {
  const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0], sx = p0[0] - p1[0] + p2[0] - p3[0]
  const dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1], sy = p0[1] - p1[1] + p2[1] - p3[1]
  const den = dx1 * dy2 - dx2 * dy1 || 1e-9
  const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den
  return [
    p1[0] - p0[0] + g * p1[0], p3[0] - p0[0] + h * p3[0], p0[0],
    p1[1] - p0[1] + g * p1[1], p3[1] - p0[1] + h * p3[1], p0[1], g, h,
  ]
}

const patch = new Float32Array(SW * SH * 3)
/** Straighten a quad out of an image {data, width, height, channels}. */
export function warp(img, quad, out = patch, w = SW, h = SH) {
  const { data, width, height, channels: ch } = img
  const H = homography(quad)
  const mx = width - 1.001, my = height - 1.001
  for (let j = 0, o = 0; j < h; j++) {
    const v = (j + 0.5) / h
    for (let i = 0; i < w; i++, o += 3) {
      const u = (i + 0.5) / w
      const d = H[6] * u + H[7] * v + 1
      let x = (H[0] * u + H[1] * v + H[2]) / d - 0.5, y = (H[3] * u + H[4] * v + H[5]) / d - 0.5
      x = x < 0 ? 0 : x > mx ? mx : x
      y = y < 0 ? 0 : y > my ? my : y
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0
      const a = (y0 * width + x0) * ch, b = a + width * ch
      const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy
      out[o] = data[a] * wa + data[a + ch] * wb + data[b] * wc + data[b + ch] * wd
      out[o + 1] = data[a + 1] * wa + data[a + ch + 1] * wb + data[b + 1] * wc + data[b + ch + 1] * wd
      out[o + 2] = data[a + 2] * wa + data[a + ch + 2] * wb + data[b + 2] * wc + data[b + ch + 2] * wd
    }
  }
  return out
}

// ── Features ────────────────────────────────────────────────────────────────
const cell = new Float32Array(GW * GH * 3)
/** SW x SH x 3 patch -> RAW features, invariant to exposure and white balance. */
export function features(p = patch, out = new Float32Array(RAW)) {
  cell.fill(0)
  for (let y = 0, o = 0; y < SH; y++) {
    const r = ((y / OS) | 0) * GW
    for (let x = 0; x < SW; x++, o += 3) {
      const c = (r + ((x / OS) | 0)) * 3
      cell[c] += p[o]; cell[c + 1] += p[o + 1]; cell[c + 2] += p[o + 2]
    }
  }
  const n = GW * GH, cw = GW / 2, cn = n / 4
  out.fill(0)
  let mean = 0, sq = 0
  for (let i = 0; i < n; i++) {
    const r = Math.sqrt(cell[i * 3] / 16), g = Math.sqrt(cell[i * 3 + 1] / 16), b = Math.sqrt(cell[i * 3 + 2] / 16)
    const l = (r + 2 * g + b) / 4
    out[i] = l; mean += l; sq += l * l
    const c = n + (((i / GW) | 0) >> 1) * cw + ((i % GW) >> 1)
    out[c] += (r - g) / 2; out[c + cn] += ((r + g) / 2 - b) / 2
  }
  mean /= n
  const k = 1 / (Math.sqrt(Math.max(0, sq / n - mean * mean)) + 0.3)
  let m1 = 0, m2 = 0
  for (let i = 0; i < cn; i++) { m1 += out[n + i]; m2 += out[n + cn + i] }
  m1 /= cn; m2 /= cn
  for (let i = 0; i < n; i++) out[i] = (out[i] - mean) * k
  for (let i = 0; i < cn; i++) { out[n + i] = (out[n + i] - m1) * k; out[n + cn + i] = (out[n + cn + i] - m2) * k }
  return out
}

const rawBuf = new Float32Array(RAW)
/** model = { mean: Float32Array(RAW), proj: Float32Array(DIM*RAW) } */
export function project(model, raw, out = new Float32Array(DIM)) {
  const { mean, proj } = model
  let norm = 0
  for (let d = 0, k = 0; d < DIM; d++) {
    let s = 0
    for (let i = 0; i < RAW; i++, k++) s += proj[k] * (raw[i] - mean[i])
    out[d] = s; norm += s * s
  }
  norm = 1 / (Math.sqrt(norm) || 1)
  for (let d = 0; d < DIM; d++) out[d] *= norm
  return out
}
export const fingerprint = (model, img, quad, out) => project(model, features(warp(img, quad), rawBuf), out)

// ── Search ──────────────────────────────────────────────────────────────────
/** index = { count, vecs: Int8Array(count*DIM), inv: Float32Array(count) } */
export function similarity(index, fp, row) {
  let s = 0
  const { vecs } = index
  for (let d = 0, k = row * DIM; d < DIM; d += 4, k += 4) {
    s += fp[d] * vecs[k] + fp[d + 1] * vecs[k + 1] + fp[d + 2] * vecs[k + 2] + fp[d + 3] * vecs[k + 3]
  }
  return s * index.inv[row]
}
export function search(index, fp, k = 12) {
  const top = []
  let floor = -2
  for (let r = 0; r < index.count; r++) {
    const s = similarity(index, fp, r)
    if (s <= floor) continue
    let i = top.length < k ? top.length : k - 1
    for (; i > 0 && top[i - 1].score < s; i--) top[i] = top[i - 1]
    top[i] = { row: r, score: s }
    if (top.length === k) floor = top[k - 1].score
  }
  return top
}
export function makeIndex(vecs, ids) {
  const count = ids.length, inv = new Float32Array(count)
  for (let r = 0; r < count; r++) {
    let s = 0
    for (let d = 0; d < DIM; d++) s += vecs[r * DIM + d] ** 2
    inv[r] = 1 / (Math.sqrt(s) || 1)
  }
  return { count, vecs, inv, ids }
}

// ── Outline detection ───────────────────────────────────────────────────────
/** Best card-shaped quads in img, strongest first. */
export function detectQuads(img, limit = 10) {
  // Work on a ~200 px copy: card borders survive, text and noise do not.
  const f = Math.max(1, Math.max(img.width, img.height) / 220)
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f)
  const px = new Float32Array(w * h * 3)
  warp(img, [[0, 0], [img.width, 0], [img.width, img.height], [0, img.height]], px, w, h)
  const bl = new Float32Array(px.length)
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let c = 0; c < 3; c++) {
    const i = (y * w + x) * 3 + c, r = w * 3
    bl[i] = (4 * px[i] + 2 * (px[i - 3] + px[i + 3] + px[i - r] + px[i + r]) + px[i - r - 3] + px[i - r + 3] + px[i + r - 3] + px[i + r + 3]) / 16
  }
  // Gradient of whichever colour channel changes most, thinned to ridges.
  const mag = new Float32Array(w * h), gx = new Float32Array(w * h), gy = new Float32Array(w * h)
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const p = y * w + x
    for (let c = 0; c < 3; c++) {
      const i = p * 3 + c, a = bl[i + 3] - bl[i - 3], b = bl[i + 3 * w] - bl[i - 3 * w], m = Math.hypot(a, b)
      if (m > mag[p]) { mag[p] = m; gx[p] = a; gy[p] = b }
    }
  }
  const edge = new Float32Array(w * h), pts = []
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const p = y * w + x
    if (mag[p] < 6) continue
    const s = Math.abs(gx[p]) > Math.abs(gy[p]) ? 1 : w
    if (mag[p] >= mag[p - s] && mag[p] > mag[p + s]) { edge[p] = Math.min(1, mag[p] / 40); pts.push(p) }
  }
  // Hough, split into near-vertical (side) and near-horizontal (top/bottom) lines.
  const STEP = Math.PI / 90, SPAN = 14, NT = SPAN * 2 + 1, R = Math.ceil(Math.hypot(w, h))
  const lines = [0, 1].map(horiz => {
    const acc = new Float32Array(NT * (2 * R + 1))
    const cs = [], sn = []
    for (let t = 0; t < NT; t++) { const a = (t - SPAN) * STEP + (horiz ? Math.PI / 2 : 0); cs.push(Math.cos(a)); sn.push(Math.sin(a)) }
    for (const p of pts) {
      const nx = gx[p] / mag[p], ny = gy[p] / mag[p], x = p % w, y = (p / w) | 0
      for (let t = 0; t < NT; t++) {
        if (Math.abs(nx * cs[t] + ny * sn[t]) < 0.96) continue
        acc[t * (2 * R + 1) + Math.round(x * cs[t] + y * sn[t]) + R] += 0.3 + edge[p]
      }
    }
    const found = []
    while (found.length < 12) {
      let best = 0, at = -1
      for (let i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; at = i }
      if (best < Math.min(w, h) * 0.12) break
      const t = (at / (2 * R + 1)) | 0, r = at % (2 * R + 1)
      found.push({ a: cs[t], b: sn[t], r: r - R })
      for (let dt = -3; dt <= 3; dt++) for (let dr = -3; dr <= 3; dr++) {
        const tt = t + dt, rr = r + dr
        if (tt >= 0 && tt < NT && rr >= 0 && rr <= 2 * R) acc[tt * (2 * R + 1) + rr] = 0
      }
    }
    return found
  })
  const meet = (p, q) => { const d = p.a * q.b - q.a * p.b; return [(p.r * q.b - q.r * p.b) / d, (p.a * q.r - q.a * p.r) / d] }
  const support = (p, q) => {
    const n = Math.max(8, Math.hypot(q[0] - p[0], q[1] - p[1]) | 0)
    let s = 0
    for (let i = Math.ceil(n * 0.06); i < n * 0.94; i++) {
      const x = Math.round(p[0] + (q[0] - p[0]) * i / n), y = Math.round(p[1] + (q[1] - p[1]) * i / n)
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue
      const o = y * w + x
      if (edge[o] || edge[o - 1] || edge[o + 1] || edge[o - w] || edge[o + w]) s++
    }
    return s / (n * 0.88)
  }
  const quads = []
  const [V, Hz] = lines
  for (const l of V) for (const r of V) {
    const lx = (l.r - l.b * h / 2) / l.a, rx = (r.r - r.b * h / 2) / r.a
    if (rx - lx < w * 0.2) continue
    for (const t of Hz) for (const b of Hz) {
      const ty = (t.r - t.a * w / 2) / t.b, by = (b.r - b.a * w / 2) / b.b
      if (by - ty < h * 0.2) continue
      const q = [meet(l, t), meet(r, t), meet(r, b), meet(l, b)]
      const d = (i, j) => Math.hypot(q[i][0] - q[j][0], q[i][1] - q[j][1])
      const W = (d(0, 1) + d(3, 2)) / 2, H = (d(0, 3) + d(1, 2)) / 2
      const off = Math.abs(Math.log(W / H / CARD_ASPECT))
      if (off > 0.22 || Math.abs(Math.log(d(0, 1) / d(3, 2))) > 0.25 || Math.abs(Math.log(d(0, 3) / d(1, 2))) > 0.25) continue
      if (q.some(([x, y]) => x < -w * 0.06 || y < -h * 0.06 || x > w * 1.06 || y > h * 1.06)) continue
      const sides = [support(q[0], q[1]), support(q[1], q[2]), support(q[2], q[3]), support(q[3], q[0])]
      const score = (sides[0] + sides[1] + sides[2] + sides[3]) / 4 + Math.min(...sides) * 0.5 - off * 1.5 + 0.5 * Math.sqrt(W * H / (w * h))
      quads.push({ score, quad: q })
    }
  }
  quads.sort((a, b) => b.score - a.score)
  const out = []
  for (const { quad } of quads) {
    if (out.some(o => Math.max(...o.map((p, i) => Math.hypot(p[0] - quad[i][0], p[1] - quad[i][1]))) < w * 0.035)) continue
    out.push(quad)
    if (out.length >= limit) break
  }
  const kx = img.width / w, ky = img.height / h
  return out.map(q => q.map(([x, y]) => [x * kx, y * ky]))
}

// ── Whole pipeline ──────────────────────────────────────────────────────────
export function scaleQuad(q, sx, sy = sx, dx = 0, dy = 0, rot = 0) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4
  const W = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]), c = Math.cos(rot), s = Math.sin(rot)
  return q.map(([x, y]) => {
    const X = (x - cx) * sx, Y = (y - cy) * sy
    return [cx + X * c - Y * s + dx * W, cy + X * s + Y * c + dy * W]
  })
}

/**
 * img: RGB(A) image; guide: optional quad where the user was told to hold the card.
 * Returns { matches: [{row, score}], quad } with matches strongest first.
 */
export function recognize(model, index, img, guide = null) {
  const tries = detectQuads(img)
  if (guide) for (const s of [0.88, 0.96, 1.04]) tries.push(scaleQuad(guide, s))
  const fp = new Float32Array(DIM)
  let hyps = tries.map(quad => ({ quad, top: search(index, fingerprint(model, img, quad, fp), 12) }))
  if (!hyps.length) return { matches: [], quad: null }
  hyps.sort((a, b) => b.top[0].score - a.top[0].score)
  // Nudge the best outlines against their own shortlist; this fixes outlines that
  // locked onto the printed inner frame, a sleeve edge or were a few pixels off.
  hyps = hyps.slice(0, 3).map(hyp => {
    let { quad } = hyp, best = hyp.top[0].score
    const rows = hyp.top.map(t => t.row)
    for (const step of [0.05, 0.025, 0.012]) {
      for (let pass = 0; pass < 2; pass++) {
        const before = best
        for (const m of [[1 + step, 1 + step], [1 - step, 1 - step], [1 + step, 1], [1 - step, 1], [1, 1 + step], [1, 1 - step],
          [1, 1, step], [1, 1, -step], [1, 1, 0, step], [1, 1, 0, -step], [1, 1, 0, 0, step], [1, 1, 0, 0, -step]]) {
          const q = scaleQuad(quad, ...m)
          fingerprint(model, img, q, fp)
          let s = -1
          for (const r of rows) s = Math.max(s, similarity(index, fp, r))
          if (s > best) { best = s; quad = q }
        }
        if (best === before) break
      }
    }
    return { quad, top: search(index, fingerprint(model, img, quad, fp), 24) }
  })
  hyps.sort((a, b) => b.top[0].score - a.top[0].score)
  return { matches: hyps[0].top, quad: hyps[0].quad }
}

// ── Verdict ─────────────────────────────────────────────────────────────────
function rowSimilarity(index, a, b) {
  let s = 0
  for (let d = 0; d < DIM; d++) s += index.vecs[a * DIM + d] * index.vecs[b * DIM + d]
  return s * index.inv[a] * index.inv[b]
}
/**
 * Turn raw matches into something to act on.
 *   printings: ids sharing the winning artwork (reprints), best first
 *   gap:       lead over the best card with DIFFERENT artwork
 *   level:     'sure' (act now) | 'likely' (act if the next frame agrees) | 'none'
 */
export function verdict(index, matches) {
  if (!matches.length) return { level: 'none', score: 0, gap: 0, printings: [], guesses: [] }
  const top = matches[0], same = [], others = []
  for (const m of matches) (m.score > top.score - 0.12 && rowSimilarity(index, top.row, m.row) > 0.72 ? same : others).push(m)
  const gap = top.score - (others[0]?.score ?? 0)
  const level = top.score >= 0.82 && gap >= 0.22 ? 'sure' : top.score >= 0.62 && gap >= 0.1 ? 'likely' : 'none'
  const out = m => ({ id: index.ids[m.row], score: m.score })
  return { level, score: top.score, gap, printings: same.map(out), guesses: matches.slice(0, 6).map(out) }
}
