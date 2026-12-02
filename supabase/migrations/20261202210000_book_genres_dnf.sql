-- ADR 0025: the book genre list follows the Kindle library, and a book can be
-- marked "did not finish".
--
-- 1. `dnf_at` marks a done item that the user did not finish. The status stays
--    `done`, so Hide done, stats and the done date treat it as consumed. The
--    API clears `dnf_at` whenever the status leaves `done`.
-- 2. `genres_locked_at` marks genre keys that the user set. Enrichment and the
--    tagger never overwrite locked keys.
-- 3. The old book genre keys move to the new list. A key without a clear new
--    home (scifi, young-adult) drops. A book left with no key gets
--    `taste_tagged_at = null`, so `npm run backfill:taste-tags` picks again.

alter table public.items
  add column if not exists dnf_at timestamptz,
  add column if not exists genres_locked_at timestamptz;

alter table public.items
  drop constraint if exists items_dnf_requires_done;
alter table public.items
  add constraint items_dnf_requires_done check (dnf_at is null or status = 'done');

with mapped as (
  select
    i.id,
    coalesce(
      (
        select array_agg(k order by first_pos)
        from (
          select new_key as k, min(ord) as first_pos
          from unnest(i.genre_keys) with ordinality as g(old_key, ord)
          join (values
            ('fantasy', 'fantasy'),
            ('mystery-crime', 'thriller-mystery'),
            ('thriller', 'thriller-mystery'),
            ('horror', 'horror'),
            ('literary', 'literary'),
            ('historical', 'literary'),
            ('romance', 'literary'),
            ('classics', 'classics'),
            ('nonfiction', 'nonfiction'),
            ('memoir-biography', 'nonfiction')
          ) as m(old_key, new_key) using (old_key)
          group by new_key
        ) picked
      ),
      '{}'
    ) as keys
  from public.items i
  where i.category = 'books'
    and i.genre_keys && array[
      'scifi', 'mystery-crime', 'thriller', 'historical', 'romance',
      'young-adult', 'memoir-biography'
    ]::text[]
)
update public.items i
set
  genre_keys = mapped.keys[1:2],
  taste_tagged_at = case when cardinality(mapped.keys) = 0 then null else i.taste_tagged_at end
from mapped
where i.id = mapped.id;

-- A book carries at most two genres.
update public.items
set genre_keys = genre_keys[1:2]
where category = 'books' and cardinality(genre_keys) > 2;
