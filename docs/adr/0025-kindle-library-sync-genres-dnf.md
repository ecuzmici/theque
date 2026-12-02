---
status: accepted
---

# Kindle library sync: theque is the source of truth, new book genres, DNF

## Context

On 2026-12-02 the owner's Kindle library (KOReader, SimpleUI) had three problems:

1. **One flat folder.** 119 books in a 3×3 cover grid, sorted A–Z. Finding a book took minutes.
2. **Wrong tags.** About 100 books carried a KOReader `custom_metadata.lua` with the old theque genres and moods (`Sci-Fi, Mystery & Crime, Thriller, Mood: Mind-bending, …`). Custom metadata overrides the tags inside the EPUB, so the curated Kindle genre never showed. The old book genre list was too broad: 110 of about 150 books carried "Sci-Fi" and 88 "Fantasy", because the alias table mapped "Science Fiction & Fantasy" to both.
3. **Missing books.** The v1 sync plugin marked every feed entry as known on its first run and never downloaded them. Nine books with a file in theque were never on the device. Nine books on the device were not in theque.

theque also had no way to say "I did not finish this book".

## Decision

1. **A new book genre list of 13**, matched to the Kindle library: Space Opera, Hard SF, Post-Apocalyptic & Dystopia, AI & Robots, Time & Reality, Weird & Uncanny, Fantasy, Horror, Thriller & Mystery, Literary, Classics, Nonfiction, Graphic & Illustrated (`BOOK_GENRES` in `src/lib/taste/taste-lists.ts`).
   - A book carries **one or two** genres (`MAX_BOOK_GENRES`). The first is the primary genre. It decides the folder on the device.
   - The alias table maps only labels that name one genre without doubt. "Science Fiction" maps to nothing, so the tagger picks. The tagger prompt lists a hint for each genre.
   - The migration `20261202210000_book_genres_dnf.sql` moves old keys to new ones for all users. A book left with no key gets `taste_tagged_at = null`, so `npm run backfill:taste-tags` picks again.
2. **`items.genres_locked_at`.** The genre picker on the book page writes `genre_keys` and sets this column. Enrichment, the tagger and the backfill scripts never change locked genres. This is the guard against problem 2 coming back.
3. **DNF is a mark on a done book: `items.dnf_at`.** The status stays `done`, so Hide done, stats and the done date treat a DNF book as read, with no change to the 30-odd places that test `status = 'done'`. A check constraint allows `dnf_at` only on a done row. `PATCH /api/items/:id` takes `dnf: true | false`, and clears `dnf_at` when the status leaves `done`. The rating card shows "Didn't finish" for books.
   - Rejected: a new `item_status` value. Every done-based rule would need a second case, and a missed case would show a DNF book as unread.
4. **The device follows a manifest, not the EPUB tags.** `GET /opds/sync` (capture token in HTTP Basic auth) lists every book in the library: title, authors, series, genres, folder, shelf (`up-next`, `finished`, `dnf`) and file. The KOReader plugin `koreader/theque.koplugin` (v2) makes the device match it:
   - one folder per primary genre in the home folder,
   - the collections Up next, Finished and DNF, rebuilt on each sync,
   - title, authors, series and genres written as KOReader custom metadata, so the tags never depend on the file,
   - books moved with their sidecar, history and collection entries, the same steps as a rename in the file browser,
   - a missing book is downloaded, a replaced file is downloaded again,
   - a device book with no file in theque is uploaded (`POST /opds/sync/upload-url`, a PUT to the staging bucket, `POST /opds/sync/attach`), up to the 30 MB file limit,
   - a book that leaves theque moves to `.theque-removed`, an unknown file moves to "Not in theque". The plugin never deletes a book.
   - It never runs while a book is open.
5. **Moods stay in theque.** The EPUB patch writes the genres only. On the device the moods buried the genres.

## Consequences

- To fix a genre or a status on the Kindle, change it in theque. The next sync moves or retags the book.
- Books above 30 MB (Watchmen, A Knight of the Seven Kingdoms, Hidden Pictures) stay on the device only. theque tracks them, the plugin places them, and nothing uploads them.
- The first sync after a move rebuilds the cover cache of the moved books on first view.
- The OPDS catalog (`docs/kindle-opds.md`) still works for browsing.
