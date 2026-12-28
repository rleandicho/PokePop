/**
 * PokePop – price refresh Edge Function (called by the pg_cron job)
 *
 * Each run refreshes as many cards as fit in the time budget:
 *   1. cards someone owns or wishlists, if older than HELD_TTL_DAYS
 *   2. then the stalest English cards in the catalog
 * Source: TCGplayer USD prices via TCGdex (no API key). It replies 202 at once
 * and works in the background, because pg_net hangs up after 5 seconds.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fetchPriceRow } from './tcgdex.js'

const BUDGET_MS     = 110_000
const MAX_CARDS     = 3000 // Supabase kills the run ("CPU Time exceeded") near 5000
const PARALLEL      = 10
const HELD_TTL_DAYS = 3
const CATALOG_POOL  = 5000

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
})

type Card = { id: string; name: string }

// PostgREST returns at most 1000 rows per request, so always page.
// deno-lint-ignore no-explicit-any
async function pages<T>(query: (from: number, to: number) => any, max: number): Promise<T[]> {
  const out: T[] = []
  while (out.length < max) {
    const { data, error } = await query(out.length, out.length + 999)
    if (error) throw new Error(error.message)
    out.push(...data)
    if (data.length < 1000) break
  }
  return out
}

// Cards TCGdex cannot price stay stale forever; shuffling stops them from
// blocking the front of the queue on every run.
function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

async function buildQueue(): Promise<Card[]> {
  const cutoff = new Date(Date.now() - HELD_TTL_DAYS * 86_400_000).toISOString()
  const rows = await pages<{ card_id: string }>((a, b) => supabase.from('wishlists').select('card_id').order('id').range(a, b), 100_000)
  const heldIds = [...new Set(rows.map(r => r.card_id.replace(/-1st$/, '')))]
  const held: Card[] = []
  for (let i = 0; i < heldIds.length; i += 200) {
    const { data, error } = await supabase.from('tcg_cards_with_price').select('id, name')
      .in('id', heldIds.slice(i, i + 200)).eq('card_language', 'en')
      .or(`price_updated_at.is.null,price_updated_at.lt.${cutoff}`)
    if (error) throw new Error(error.message)
    held.push(...data)
  }
  const stalest = await pages<Card>((a, b) => supabase.from('tcg_cards_with_price').select('id, name')
    .eq('card_language', 'en').or(`price_updated_at.is.null,price_updated_at.lt.${cutoff}`)
    .order('price_updated_at', { ascending: true, nullsFirst: true }).order('id').range(a, b), CATALOG_POOL)
  const seen = new Set(held.map(c => c.id))
  return [...shuffle(held), ...shuffle(stalest.filter(c => !seen.has(c.id)))]
}

// The endpoint is public (pg_cron calls it without a key), so ignore repeat calls.
async function ranRecently(): Promise<boolean> {
  const since = new Date(Date.now() - 15 * 60_000).toISOString()
  const { count, error } = await supabase.from('tcg_prices')
    .select('card_id', { count: 'exact', head: true }).gte('updated_at', since)
  if (error) throw new Error(error.message)
  return (count ?? 0) >= 200
}

async function run() {
  const started = Date.now()
  try {
    if (await ranRecently()) { console.log('skipped: already ran in the last 15 minutes'); return }
    const queue = await buildQueue()
    let next = 0, updated = 0
    // deno-lint-ignore no-explicit-any
    let batch: any[] = []
    const flush = async () => {
      const rows = batch
      batch = []
      if (!rows.length) return
      const { error } = await supabase.from('tcg_prices').upsert(rows, { onConflict: 'card_id' })
      if (error) throw new Error(error.message)
      updated += rows.length
    }
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (next < Math.min(queue.length, MAX_CARDS) && Date.now() - started < BUDGET_MS) {
        const card = queue[next++]
        const row = await fetchPriceRow(card.id, card.name).catch(() => null)
        if (row) batch.push(row)
        if (batch.length >= 50) await flush()
      }
    }))
    await flush()
    console.log(JSON.stringify({ ok: true, queued: queue.length, tried: next, updated, seconds: Math.round((Date.now() - started) / 1000) }))
  } catch (err) {
    console.error('price refresh failed:', String(err))
  }
}

Deno.serve(() => {
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(run())
  return new Response(JSON.stringify({ ok: true, started: true }), { status: 202, headers: { 'Content-Type': 'application/json' } })
})
