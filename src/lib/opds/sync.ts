// The Kindle sync manifest (ADR 0025, docs/kindle-sync.md). Pure functions only:
// `src/app/opds/sync/route.ts` loads the rows and sends the JSON this file builds.
//
// The theque KOReader plugin reads the manifest and makes the device match it:
// one folder per primary genre, the collections Up next, Finished and DNF, and
// the genre tags of each book. The manifest is the whole truth. A book that is
// not in it leaves the library on the device.

import type { Json } from "@/lib/database.types";
import { authorsOf, displayTitleOf } from "@/lib/opds/feed";
import { BOOK_GENRES, genreLabel, MAX_BOOK_GENRES } from "@/lib/taste/taste-lists";

export const SYNC_MANIFEST_VERSION = 1;

/** The folder for a book with no genre. It should stay empty. */
export const UNSORTED_FOLDER = "Unsorted";

export type SyncShelf = "up-next" | "finished" | "dnf";

export const SYNC_SHELVES: readonly { key: SyncShelf; label: string }[] = [
  { key: "up-next", label: "Up next" },
  { key: "finished", label: "Finished" },
  { key: "dnf", label: "DNF" },
];

/** The item columns the manifest reads. */
export type SyncBookRow = {
  id: string;
  title: string | null;
  structured: Json;
  genre_keys: string[] | null;
  status: string;
  dnf_at: string | null;
  done_at: string | null;
  rating_personal: number | null;
  created_at: string;
  updated_at: string;
  file_name: string | null;
  file_bytes: number | null;
  file_sha256: string | null;
  file_uploaded_at: string | null;
};

export const SYNC_BOOK_COLUMNS =
  "id, title, structured, genre_keys, status, dnf_at, done_at, rating_personal, created_at, updated_at, file_name, file_bytes, file_sha256, file_uploaded_at";

export type SyncBook = {
  id: string;
  title: string;
  authors: string[];
  series: string | null;
  series_index: number | null;
  /** Genre labels, primary first. One or two. */
  genres: string[];
  /** The device folder: the label of the primary genre. */
  folder: string;
  shelf: SyncShelf;
  rating: number | null;
  /** When the book was added to theque, for "newest first" sorting on the device. */
  added_at: string;
  /** Null when theque holds no file. The device may then upload its own copy. */
  file: { url: string; sha256: string; bytes: number; uploaded_at: string } | null;
};

export type SyncManifest = {
  version: number;
  generated_at: string;
  folders: string[];
  shelves: { key: SyncShelf; label: string }[];
  books: SyncBook[];
};

function asRecord(value: Json): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function positiveNumber(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** The shelf of a book. Inbox counts as Up next: it is in the library and not read. */
export function shelfOf(row: Pick<SyncBookRow, "status" | "dnf_at">): SyncShelf | null {
  if (row.status === "dismissed") return null;
  if (row.status === "done") return row.dnf_at ? "dnf" : "finished";
  return "up-next";
}

/** Genre labels, primary first. Unknown keys drop out. */
export function genreLabelsOf(row: Pick<SyncBookRow, "genre_keys">): string[] {
  const out: string[] = [];
  for (const key of row.genre_keys ?? []) {
    const label = genreLabel("books", key);
    if (label && !out.includes(label)) out.push(label);
    if (out.length >= MAX_BOOK_GENRES) break;
  }
  return out;
}

/**
 * Build the manifest. A dismissed book is out of the library, so it is not in
 * the manifest. Order: by title, so the JSON diff of two syncs stays readable.
 */
export function buildSyncManifest(rows: SyncBookRow[], origin: string, now: string): SyncManifest {
  const books: SyncBook[] = [];
  for (const row of rows) {
    const shelf = shelfOf(row);
    if (!shelf) continue;
    const structured = asRecord(row.structured);
    const genres = genreLabelsOf(row);
    const series = typeof structured.series === "string" && structured.series.trim() ? structured.series.trim() : null;
    books.push({
      id: row.id,
      title: displayTitleOf(row),
      authors: authorsOf(row.structured),
      series,
      series_index: series ? positiveNumber(structured.series_index) : null,
      genres,
      folder: genres[0] ?? UNSORTED_FOLDER,
      shelf,
      rating: row.rating_personal,
      added_at: row.created_at,
      file:
        row.file_sha256 && row.file_bytes && row.file_uploaded_at
          ? {
              url: `${origin}/opds/file/${row.id}`,
              sha256: row.file_sha256,
              bytes: row.file_bytes,
              uploaded_at: row.file_uploaded_at,
            }
          : null,
    });
  }
  books.sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id));
  return {
    version: SYNC_MANIFEST_VERSION,
    generated_at: now,
    folders: [...BOOK_GENRES.map((g) => g.label), UNSORTED_FOLDER],
    shelves: [...SYNC_SHELVES],
    books,
  };
}
