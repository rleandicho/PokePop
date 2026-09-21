-- Lock down anonymous write access.
--
-- The anon key ships in the frontend bundle, so any policy granted to the `public` role is
-- writable by anyone on the internet. These policies were named "admin ..." but applied to
-- everyone. The app itself never writes to these tables/bucket from the browser (its only
-- client-side write is the tcg_prices price refresh, which is untouched here); the import
-- scripts use SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS and does not need these policies.
--
-- Public SELECT policies are intentionally kept so card browsing keeps working.

drop policy if exists "tcg_cards are admin writable"  on public.tcg_cards;
drop policy if exists "tcg_cards are admin updatable" on public.tcg_cards;
drop policy if exists "tcg_sets are admin writable"   on public.tcg_sets;
drop policy if exists "tcg_sets are admin updatable"  on public.tcg_sets;

-- Storage: no anonymous uploads to card-images (service role uploads bypass RLS).
drop policy if exists "Upload card-images" on storage.objects;

-- Belt and braces: cap what the bucket will accept even from privileged clients.
-- Existing objects are all image/jpeg, max ~1.07 MB. SVG is deliberately excluded.
update storage.buckets
   set file_size_limit    = 5242880,   -- 5 MB
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'card-images';
