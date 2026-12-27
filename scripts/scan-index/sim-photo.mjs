/** Fake phone photo of a card: tilt, perspective, blur, glare, foil, shadow, clutter. For tests only. */
import sharp from 'sharp'
import { homography } from '../../src/lib/scan/core.js'

function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const inv = m => { const [a, b, c, d, e, f, g, h] = m, i = 1; const A = e * i - f * h, B = c * h - b * i, C = b * f - c * e, D = f * g - d * i, E = a * i - c * g, F = c * d - a * f, G = d * h - e * g, Hh = b * g - a * h, I = a * e - b * d; return [A, B, C, D, E, F, G, Hh, I] }

/** level 0 = easy, 1 = typical, 2 = nasty. Returns { data, width, height, channels, guide, truth } */
export async function simPhoto(file, seed, level = 1, W = 540, H = 720) {
  const R = rng(seed * 7919 + 17), r = (a, b) => a + R() * (b - a), k = [0.4, 1, 1.7][level]
  const { data: card, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const cw = W * 0.74 * (1 + r(-0.13, 0.08) * k), ch = cw * 88 / 63, cx = W / 2 + r(-20, 20) * k, cy = H / 2 + r(-20, 20) * k
  const a = r(-0.09, 0.09) * k, j = () => r(-0.025, 0.025) * k * cw
  const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const x = u * cw / 2, y = v * ch / 2; return [cx + x * Math.cos(a) - y * Math.sin(a) + j(), cy + x * Math.sin(a) + y * Math.cos(a) + j()] })
  const M = inv(homography(quad))
  const bg = [r(15, 235), r(15, 235), r(15, 235)], fr = r(0.01, 0.2), wob = r(0, 6), grain = r(2, 22)
  const stripes = Array.from({ length: 4 }, () => ({ a: r(0, 3.14), p: r(-300, 900), w: r(4, 90), c: [r(0, 255), r(0, 255), r(0, 255)] }))
  const gain = [r(0.8, 1.2), r(0.88, 1.12), r(0.75, 1.25)], ex = r(0.55, 1.15), lift = r(0, 22), sh = [r(-0.3, 0.3) * k, r(-0.3, 0.3) * k]
  const blobs = Array.from({ length: Math.round(r(0, 1.7) * k) }, () => ({ x: r(0, W), y: r(0, H), s: r(20, 85), e: r(0.5, 3), t: r(0, 3.14), a: r(70, 230) }))
  const foil = R() < 0.4 ? { a: r(10, 38) * k, x: r(-0.03, 0.03), y: r(-0.03, 0.03), p: r(0, 6) } : null
  const out = Buffer.alloc(W * H * 3)
  for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 3) {
    const w = M[6] * x + M[7] * y + M[8], u = (M[0] * x + M[1] * y + M[2]) / w, v = (M[3] * x + M[4] * y + M[5]) / w
    let px = null, al = 0
    if (u >= 0 && v >= 0 && u < 1 && v < 1) { const i = (Math.floor(v * info.height) * info.width + Math.floor(u * info.width)) * 4; px = i; al = card[i + 3] / 255 }
    let gl = 0
    for (const b of blobs) { const c = Math.cos(b.t), s = Math.sin(b.t), X = (x - b.x) * c + (y - b.y) * s, Y = ((y - b.y) * c - (x - b.x) * s) * b.e; gl += b.a * Math.exp(-(X * X + Y * Y) / (2 * b.s * b.s)) }
    const g = ex * (1 + sh[0] * (x / W - 0.5) * 2 + sh[1] * (y / H - 0.5) * 2)
    for (let c = 0; c < 3; c++) {
      let b = bg[c] + grain * Math.sin(fr * x + wob * Math.sin(y * 0.01))
      for (const s of stripes) if (Math.abs(x * Math.cos(s.a) + y * Math.sin(s.a) - s.p) < s.w) b = s.c[c]
      let t = al ? card[px + c] * al + b * (1 - al) : b
      if (foil && al) t += foil.a * Math.sin(foil.x * x + foil.y * y + foil.p + c * 2.1)
      out[o + c] = Math.max(0, Math.min(255, t * gain[c] * g + lift + gl + (R() - 0.5) * 14))
    }
  }
  const gw = W * 0.74, gh = gw * 88 / 63, guide = [[W / 2 - gw / 2, H / 2 - gh / 2], [W / 2 + gw / 2, H / 2 - gh / 2], [W / 2 + gw / 2, H / 2 + gh / 2], [W / 2 - gw / 2, H / 2 + gh / 2]]
  const data = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).blur(0.3 + R() * 1.6 * k).raw().toBuffer()
  return { data, width: W, height: H, channels: 3, guide, truth: quad }
}
