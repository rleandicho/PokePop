import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fetchCardsByIds, fetchCardsFromDb } from '../lib/cardDb'

// Recognition matches the card's picture against a fingerprint of every card in
// the catalog (see src/lib/scan/core.js). Nothing is uploaded: it runs on device.

const FRAME_W = 540
const FRAME_H = 720
const GUIDE_W = 0.74 // card guide width as a share of the preview (keep in sync with the overlay)
const GROUPS = [
  { id: 'en', label: 'English' },
  { id: 'ja', label: 'Japanese' },
  { id: 'zh', label: 'Chinese' },
]
const GROUP_KEY = 'pokepop-scan-language'

const guideQuad = (() => {
  const w = FRAME_W * GUIDE_W, h = w * 88 / 63, x = (FRAME_W - w) / 2, y = (FRAME_H - h) / 2
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
})()

function storedGroup() {
  try {
    const g = localStorage.getItem(GROUP_KEY)
    return GROUPS.some(x => x.id === g) ? g : 'en'
  } catch { return 'en' }
}

function priceOf(card, field = 'market') {
  const p = card.tcgplayer?.prices
  return card[`${field}_price`] ?? p?.holofoil?.[field] ?? p?.normal?.[field] ?? p?.reverseHolofoil?.[field] ?? p?.other?.[field] ?? null
}
const money = v => (v ? `$${Number(v).toFixed(2)}` : 'No price')

function cameraMessage(err) {
  if (err?.name === 'NotAllowedError') return 'Camera access is blocked. Allow it in your browser settings, or use a photo instead.'
  if (err?.name === 'NotFoundError') return 'No camera found. Use a photo instead.'
  return 'Could not start the camera. Close other apps using it, or use a photo instead.'
}

export default function CardScanner({ user, isDark = false, onToast, onCardAdded, onBack }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const workerRef = useRef(null)
  const pendingRef = useRef(new Map())
  const seqRef = useRef(0)
  const lastSavedRef = useRef(null) // artwork just added: ignore it until it leaves the frame

  const [group, setGroup] = useState(storedGroup)
  const [cameraOn, setCameraOn] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [outline, setOutline] = useState(null)
  const [result, setResult] = useState(null) // { cards, selectedId, kind: 'match' | 'guess' | 'search', close }
  const [edition, setEdition] = useState('')
  const [saving, setSaving] = useState('')
  const [query, setQuery] = useState('')
  const [session, setSession] = useState([])

  // ── Worker ────────────────────────────────────────────────────────────────
  const ask = useCallback((message, transfer = []) => new Promise((resolve, reject) => {
    if (!workerRef.current) {
      const worker = new Worker(new URL('../lib/scan/worker.js', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }) => {
        const p = pendingRef.current.get(data.seq)
        pendingRef.current.delete(data.seq)
        if (data.error) p?.reject(new Error(data.error))
        else p?.resolve(data)
      }
      worker.onerror = () => {
        pendingRef.current.forEach(p => p.reject(new Error('Scanner failed to load')))
        pendingRef.current.clear()
      }
      workerRef.current = worker
    }
    const seq = ++seqRef.current
    pendingRef.current.set(seq, { resolve, reject })
    workerRef.current.postMessage({ seq, ...message }, transfer)
  }), [])

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    setCameraOn(false)
    setOutline(null)
  }, [])

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    workerRef.current?.terminate()
    workerRef.current = null
  }, [])

  // ── Results ───────────────────────────────────────────────────────────────
  const showMatch = useCallback(async (v, kind) => {
    const list = kind === 'match' ? v.printings : v.guesses
    const cards = await fetchCardsByIds(list.map(p => p.id))
    if (!cards.length) return false
    // Reprints can be pixel-identical apart from the tiny set number: ask, don't guess.
    const close = kind === 'match' && list.length > 1 && list[0].score - list[1].score < 0.05
    setEdition('')
    setResult({ cards, selectedId: cards[0].id, kind, close })
    return true
  }, [])

  const resume = useCallback(() => {
    setResult(null)
    setOutline(null)
    setError('')
  }, [])

  // ── Live scanning ─────────────────────────────────────────────────────────
  const scanning = cameraOn && !result
  useEffect(() => {
    if (!scanning) return undefined
    let live = true
    const recent = [] // artwork ids from the last few frames that looked plausible
    let blanks = 0, misses = 0
    const wait = ms => new Promise(r => setTimeout(r, ms))

    async function loop() {
      setStatus('Loading card data…')
      try {
        await ask({ group })
      } catch {
        if (live) { setError('Could not load the card data. Check your connection and try again.'); stopCamera() }
        return
      }
      if (live) setStatus('Fit the whole card inside the frame')
      while (live) {
        const video = videoRef.current, canvas = canvasRef.current
        if (!video || !canvas || video.readyState < 2 || document.hidden) { await wait(150); continue }
        // Grab exactly the part of the video the preview shows (object-cover).
        const vw = video.videoWidth, vh = video.videoHeight
        const s = Math.max(FRAME_W / vw, FRAME_H / vh), sw = FRAME_W / s, sh = FRAME_H / s
        canvas.width = FRAME_W; canvas.height = FRAME_H
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, FRAME_W, FRAME_H)
        const { data } = ctx.getImageData(0, 0, FRAME_W, FRAME_H)

        try {
          const v = await ask({ group, image: { data, width: FRAME_W, height: FRAME_H }, guide: guideQuad }, [data.buffer])
          if (!live) return
          const plausible = v.level !== 'none'
          setOutline(plausible ? v.quad : null)
          if (!plausible) {
            recent.length = 0
            if (++blanks >= 2) lastSavedRef.current = null
            if (++misses === 25) setStatus('Still looking. Try less glare, a plain background, or filling the frame')
          } else {
            blanks = 0
            const ids = v.printings.map(p => p.id)
            if (lastSavedRef.current && ids.some(id => lastSavedRef.current.includes(id))) {
              setStatus('Added. Show me the next card')
            } else {
              const agreed = recent.some(prev => prev.includes(ids[0]) || ids.includes(prev[0]))
              recent.push(ids)
              if (recent.length > 3) recent.shift()
              if (v.level === 'sure' || agreed) {
                if (await showMatch(v, 'match')) { navigator.vibrate?.(40); return }
              } else setStatus('Hold steady…')
            }
          }
        } catch {
          if (live) setStatus('Connection hiccup, retrying…')
          await wait(800)
        }
        await wait(80)
      }
    }
    loop()
    return () => { live = false }
  }, [scanning, group, ask, showMatch, stopCamera])

  async function startCamera() {
    resume()
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot open the camera. Use a photo instead.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      })
      if (!videoRef.current) { stream.getTracks().forEach(t => t.stop()); return }
      streamRef.current = stream
      stream.getVideoTracks()[0]?.addEventListener('ended', stopCamera)
      videoRef.current.srcObject = stream
      videoRef.current.play?.().catch(() => {})
      setCameraOn(true)
    } catch (err) {
      setError(cameraMessage(err))
    }
  }

  async function scanPhoto(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    stopCamera()
    resume()
    setBusy(true)
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      const k = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height))
      const w = Math.round(bitmap.width * k), h = Math.round(bitmap.height * k)
      const canvas = document.createElement('canvas')
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bitmap, 0, 0, w, h)
      bitmap.close()
      const { data } = ctx.getImageData(0, 0, w, h)
      // The photo may already be cropped to the card, so also try its full extent.
      const guide = [[0, 0], [w, 0], [w, h], [0, h]]
      const v = await ask({ group, image: { data, width: w, height: h }, guide }, [data.buffer])
      const shown = v.guesses.length && await showMatch(v, v.level === 'none' ? 'guess' : 'match')
      if (!shown) setError('No card found in that photo. Try one with the whole card visible.')
    } catch {
      setError('Could not read that photo. Try another one.')
    } finally {
      setBusy(false)
    }
  }

  async function runSearch(e) {
    e.preventDefault()
    const search = query.trim()
    if (!search) return
    setBusy(true)
    setError('')
    try {
      const find = langFilter => fetchCardsFromDb({ search, sort: 'newest', page: 1, pageSize: 24, langFilter })
      let { cards } = await find(group === 'zh' ? null : group)
      if (!cards.length) ({ cards } = await find(null))
      setEdition('')
      if (cards.length) setResult({ cards, selectedId: cards[0].id, kind: 'search', close: false })
      else setError(`Nothing found for "${search}".`)
    } catch {
      setError('Search failed. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  function changeGroup(id) {
    setGroup(id)
    resume()
    try { localStorage.setItem(GROUP_KEY, id) } catch { /* private mode */ }
  }

  // ── Saving: same rules as CardGrid.saveCard (add copies, never overwrite) ──
  async function saveCard(card, owned) {
    if (!user) { onToast?.('Login to save scanned cards 💖'); return }
    setSaving(owned ? 'owned' : 'wish')
    const ed = edition || 'unspecified', tier = edition ? card.tcgplayer?.prices?.[edition] : null
    try {
      const { data: existing, error: readError } = await supabase
        .from('wishlists')
        .select('owned, quantity')
        .eq('user_id', user.id).eq('card_id', card.id).eq('edition', ed).eq('language', 'english')
        .maybeSingle()
      if (readError) throw readError
      if (existing && !owned) {
        onToast?.(existing.owned ? 'Already in your collection ✅' : 'Already on your wishlist ✅')
        return
      }
      const price = tier?.market ?? priceOf(card)
      const payload = {
        user_id: user.id,
        card_id: card.id,
        name: card.name,
        image: card.images?.small,
        market_price: price,
        mid_price: tier?.mid ?? priceOf(card, 'mid'),
        low_price: tier?.low ?? priceOf(card, 'low'),
        owned,
        edition: ed,
        language: 'english',
      }
      if (owned) payload.quantity = existing?.owned ? (existing.quantity || 1) + 1 : 1
      const { error: writeError } = await supabase
        .from('wishlists')
        .upsert(payload, { onConflict: 'user_id,card_id,edition,language' })
      if (writeError) throw writeError

      onCardAdded?.(card.id, owned, 'english')
      onToast?.(!owned ? 'Added to Wishlist! 💖' : existing?.owned ? `Added another copy (${payload.quantity} total) ✨📦` : 'Added to Collection! ✨📦')
      setSession(prev => [{ key: `${card.id}-${Date.now()}`, name: card.name, image: card.images?.small, price, owned }, ...prev])
      if (result?.kind === 'match') lastSavedRef.current = result.cards.map(c => c.id)
      if (cameraOn) resume()
    } catch {
      onToast?.('Could not save card. Try again.')
    } finally {
      setSaving('')
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  const muted = isDark ? 'text-violet-100/70' : 'text-slate-500'
  const panel = isDark ? 'bg-slate-900/70 border-violet-300/20' : 'bg-white/85 border-pink-100'
  const quiet = isDark ? 'bg-slate-900 text-violet-100 border-violet-300/20' : 'bg-white text-violet-600 border-violet-100'
  const selected = result?.cards.find(c => c.id === result.selectedId)
  const hasReverse = selected?.tcgplayer?.prices?.reverseHolofoil != null
  const sessionOwned = session.filter(s => s.owned)
  const total = sessionOwned.reduce((sum, s) => sum + (Number(s.price) || 0), 0)
  const heading = !result ? '' : result.kind === 'guess' ? 'Not sure. Is it one of these?'
    : result.kind === 'search' ? `Results for "${query.trim()}"`
      : result.close ? 'Which printing? Check the number on the card'
        : result.cards.length > 1 ? 'Other printings with this art' : ''

  return (
    <section className="px-4 pt-4 pb-24">
      <div className={`mx-auto max-w-5xl rounded-[2rem] border p-4 sm:p-6 shadow-xl ${
        isDark ? 'bg-slate-950/70 border-violet-300/20 text-violet-50' : 'bg-white/75 border-pink-100 text-slate-700'
      }`}>
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="text-2xl sm:text-3xl font-black">Scan a card</h2>
          <button type="button" onClick={onBack} className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold border ${quiet}`}>
            Back
          </button>
        </div>

        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Card language">
          {GROUPS.map(g => (
            <button
              key={g.id}
              type="button"
              aria-pressed={group === g.id}
              onClick={() => changeGroup(g.id)}
              className={`rounded-full border px-4 py-2 text-xs font-bold ${group === g.id ? 'bg-pink-400 border-pink-400 text-white' : quiet}`}
            >
              {g.label}
            </button>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
          {/* ── Camera ── */}
          <div className={selected ? 'hidden lg:block' : ''}>
            <div className="relative mx-auto aspect-[3/4] w-full max-w-[420px] overflow-hidden rounded-[1.5rem] bg-slate-900">
              <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 h-full w-full object-cover" />
              {cameraOn && (
                <>
                  <div
                    className="pointer-events-none absolute left-1/2 top-1/2 w-[74%] -translate-x-1/2 -translate-y-1/2 rounded-2xl border-2 border-white/80"
                    style={{ aspectRatio: '63 / 88', boxShadow: '0 0 0 100vmax rgba(15, 10, 30, 0.45)' }}
                  />
                  {outline && !result && (
                    <svg viewBox={`0 0 ${FRAME_W} ${FRAME_H}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
                      <polygon points={outline.map(p => p.join(',')).join(' ')} fill="none" stroke="#34d399" strokeWidth="6" strokeLinejoin="round" />
                    </svg>
                  )}
                  <p role="status" className="absolute inset-x-3 bottom-3 rounded-full bg-slate-950/80 px-3 py-2 text-center text-xs font-bold text-white">
                    {result ? 'Paused' : status}
                  </p>
                </>
              )}
              {!cameraOn && (
                <div className="absolute inset-0 grid place-items-center p-6 text-center text-white">
                  <div>
                    <p className="mb-4 text-sm font-semibold">Hold a card in the frame and it is recognised by its picture.</p>
                    <button type="button" onClick={startCamera} className="rounded-full bg-gradient-to-r from-pink-400 to-violet-500 px-6 py-3 text-sm font-bold text-white shadow-md">
                      Start camera
                    </button>
                  </div>
                </div>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />
            <div className="mx-auto mt-3 flex max-w-[420px] gap-2">
              <label className={`flex-1 cursor-pointer rounded-full border px-4 py-2.5 text-center text-sm font-bold focus-within:ring-2 focus-within:ring-pink-400 ${quiet}`}>
                {busy ? 'Working…' : 'Use a photo'}
                <input type="file" accept="image/*" onChange={scanPhoto} disabled={busy} className="sr-only" />
              </label>
              {cameraOn && (
                <button type="button" onClick={stopCamera} className={`flex-1 rounded-full border px-4 py-2.5 text-sm font-bold ${quiet}`}>
                  Stop camera
                </button>
              )}
            </div>
          </div>

          {/* ── Result / search ── */}
          <div className="min-w-0 space-y-4">
            {error && <p role="alert" className="rounded-2xl bg-rose-500/15 px-4 py-3 text-sm font-semibold text-rose-500">{error}</p>}

            {selected && (
              <article className={`rounded-3xl border p-4 shadow-sm ${panel}`}>
                <div className="flex gap-4">
                  <img src={selected.images?.small} alt={selected.name} className="w-28 sm:w-36 shrink-0 self-start rounded-xl" />
                  <div className="min-w-0">
                    <h3 className="text-lg font-black leading-tight">{selected.english_name || selected.name}</h3>
                    <p className={`mt-1 text-sm ${muted}`}>{selected.set?.name}</p>
                    <p className={`text-sm font-bold ${muted}`}>#{selected.number}{selected.rarity ? ` · ${selected.rarity}` : ''}</p>
                    <p className="mt-2 text-2xl font-black text-emerald-500">
                      {money(edition ? selected.tcgplayer?.prices?.[edition]?.market : priceOf(selected))}
                    </p>
                    {hasReverse && (
                      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Finish">
                        {[['', 'Standard'], ['reverseHolofoil', 'Reverse holo']].map(([value, label]) => (
                          <button key={label} type="button" aria-pressed={edition === value} onClick={() => setEdition(value)}
                            className={`rounded-full border px-3 py-1.5 text-xs font-bold ${edition === value ? 'bg-pink-400 border-pink-400 text-white' : quiet}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {result.cards.length > 1 && (
                  <div className="mt-4">
                    <p className={`mb-2 text-xs font-bold ${result.close || result.kind === 'guess' ? 'text-pink-500' : muted}`}>{heading}</p>
                    <div className="flex gap-2 overflow-x-auto pb-2">
                      {result.cards.map(card => (
                        <button
                          key={card.id}
                          type="button"
                          aria-pressed={card.id === selected.id}
                          onClick={() => { setResult(r => ({ ...r, selectedId: card.id })); setEdition('') }}
                          className={`w-24 shrink-0 rounded-2xl border-2 p-1.5 text-left ${card.id === selected.id ? 'border-pink-400' : 'border-transparent'}`}
                        >
                          <img src={card.images?.small} alt="" loading="lazy" className="w-full rounded-lg" />
                          <span className="mt-1 block text-xs font-black">#{card.number}</span>
                          <span className={`block truncate text-[11px] ${muted}`}>{card.set?.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="mt-4 grid grid-cols-2 gap-2">
                  <button type="button" disabled={!!saving} onClick={() => saveCard(selected, true)}
                    className="rounded-full bg-emerald-500 px-3 py-3 text-sm font-bold text-white disabled:opacity-50">
                    {saving === 'owned' ? 'Saving…' : 'Add to collection'}
                  </button>
                  <button type="button" disabled={!!saving} onClick={() => saveCard(selected, false)}
                    className="rounded-full bg-violet-500 px-3 py-3 text-sm font-bold text-white disabled:opacity-50">
                    {saving === 'wish' ? 'Saving…' : 'Wishlist'}
                  </button>
                  <button type="button" onClick={resume} className={`col-span-2 rounded-full border px-3 py-2.5 text-sm font-bold ${quiet}`}>
                    {cameraOn ? 'Not this card, scan again' : 'Close'}
                  </button>
                </div>
              </article>
            )}

            <form onSubmit={runSearch} className="flex gap-2">
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                aria-label="Search by name, number or set"
                placeholder="Or type a name, number or set"
                className={`min-w-0 flex-1 rounded-full border px-4 py-2.5 text-base outline-none focus:ring-2 focus:ring-pink-400 ${
                  isDark ? 'bg-slate-900/80 border-violet-300/20 text-violet-50 placeholder:text-violet-100/50' : 'bg-white border-pink-100 text-slate-700 placeholder:text-slate-400'
                }`}
              />
              <button type="submit" disabled={busy} className={`rounded-full border px-5 py-2.5 text-sm font-bold disabled:opacity-50 ${quiet}`}>Search</button>
            </form>

            {session.length > 0 && (
              <div className={`rounded-3xl border p-4 ${panel}`}>
                <p className="text-sm font-black">
                  Added just now{sessionOwned.length > 0 && <span className="text-emerald-500"> · {sessionOwned.length} collected, {`$${total.toFixed(2)}`}</span>}
                </p>
                <ul className="mt-3 flex gap-2 overflow-x-auto pb-1">
                  {session.map(s => (
                    <li key={s.key} className="w-16 shrink-0">
                      <img src={s.image} alt={s.name} className="w-full rounded-md" />
                      <span className={`mt-1 block truncate text-[11px] font-semibold ${muted}`}>{s.owned ? money(s.price) : 'Wishlist'}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
