-- Browse (English, newest first) counts and orders on card_language + release_date + number.
-- Without this the exact count seq-scans ~77k rows (~1.9s) against the anon role's 3s statement timeout,
-- which made the Browse grid intermittently come back empty. With it: count ~12ms, page query <1ms.
create index if not exists tcg_cards_lang_release_idx
  on public.tcg_cards (card_language, release_date desc, number);

analyze public.tcg_cards;
