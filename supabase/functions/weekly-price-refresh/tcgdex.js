/**
 * TCGplayer (USD) prices via TCGdex. Shared by the edge function and by
 * src/lib/cardDb.js, so keep it plain JS with no imports.
 */
const SETS = {
  zsv10pt5: 'sv10.5b', rsv10pt5: 'sv10.5w', sm35: 'sm3.5', sm75: 'sm7.5',
  swsh35: 'swsh3.5', swsh45: 'swsh4.5', swsh45sv: 'swsh4.5sv', pgo: 'swsh10.5', swsh12pt5gg: 'swsh12.5gg',
  pbl: 'me05', me55: '30th', me55c: '30th-c', hsp: 'hgssp', fut20: 'fut2020', mcd21: '2021swsh', mcd22: '2022swsh',
}

/** Our card id ("sv3pt5-6") -> TCGdex id ("sv03.5-006"). */
export function tcgdexId(id) {
  const at = id.lastIndexOf('-')
  let set = id.slice(0, at), num = id.slice(at + 1)
  if (SETS[set]) set = SETS[set]
  else {
    const m = set.match(/^(sv|me|swsh)(\d+)(pt5)?$/)
    if (m) set = m[1] + (m[1] === 'swsh' ? m[2] : m[2].padStart(2, '0')) + (m[3] ? '.5' : '')
  }
  if (/^(sv|me)(\d|p$|e$)|^30th|^swsh10\.5$|^swsh12\.5$/.test(set) && /^\d+$/.test(num)) num = num.padStart(3, '0')
  if (set === 'bwp') num = num.replace(/^BW0(\d\d)$/, 'BW$1')
  return `${set}-${num}`
}

const plain = s => (s ?? '').normalize('NFD').replace(/[^a-z0-9]/gi, '').toLowerCase()

// Rarely sold cards sometimes get a nonsense market price (Aquapolis Lugia: market
// $120, cheapest listing $10,000). Keeping our older price beats storing that.
const implausible = v => v?.marketPrice != null && v.lowPrice > 5 && v.marketPrice < v.lowPrice * 0.5

/** TCGdex card -> tcg_prices row, or null when unpriced, implausible or not the same card. */
export function priceRow(cardId, cardName, dex) {
  const t = dex?.pricing?.tcgplayer
  if (!t || plain(dex.name) !== plain(cardName)) return null
  // On WotC cards the plain columns mean Unlimited; 1st Edition has its own columns.
  const normal = t.normal ?? t.unlimited
  const holo = t.holofoil ?? t['unlimited-holofoil']
  const reverse = t['reverse-holofoil']
  if (implausible(holo ?? normal)) return null // the price shown for the card
  const row = {
    card_id: cardId,
    normal_market: normal?.marketPrice ?? null, normal_mid: normal?.midPrice ?? null, normal_low: normal?.lowPrice ?? null,
    holofoil_market: holo?.marketPrice ?? null, holofoil_mid: holo?.midPrice ?? null, holofoil_low: holo?.lowPrice ?? null,
    reverse_holo_market: reverse?.marketPrice ?? null, reverse_holo_mid: reverse?.midPrice ?? null, reverse_holo_low: reverse?.lowPrice ?? null,
    first_ed_holo_market: t['1st-edition-holofoil']?.marketPrice ?? null,
    first_ed_normal_market: t['1st-edition']?.marketPrice ?? t['1st-edition-normal']?.marketPrice ?? null,
    price_source: 'tcgplayer',
    updated_at: new Date().toISOString(),
  }
  const priced = ['normal_market', 'holofoil_market', 'reverse_holo_market', 'first_ed_holo_market', 'first_ed_normal_market']
  return priced.some(k => row[k] != null) ? row : null
}

export async function fetchPriceRow(cardId, cardName) {
  const res = await fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(tcgdexId(cardId))}`, { signal: AbortSignal.timeout(10000) })
  return res.ok ? priceRow(cardId, cardName, await res.json()) : null
}
