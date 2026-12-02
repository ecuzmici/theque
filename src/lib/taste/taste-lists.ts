import type { ItemCategory } from "@/lib/database.types";
import type { ShelfId } from "@/lib/shelves";

// Fixed genre and mood lists (ADR 0020). Users cannot add or rename entries.

export const WATCH_GENRES = [
  { key: "horror", label: "Horror" },
  { key: "thriller", label: "Thriller" },
  { key: "mystery", label: "Mystery" },
  { key: "crime", label: "Crime" },
  { key: "scifi-fantasy", label: "Sci-Fi & Fantasy" },
  { key: "comedy", label: "Comedy" },
  { key: "action-adventure", label: "Action & Adventure" },
  { key: "war-history", label: "War & History" },
  { key: "romance", label: "Romance" },
  { key: "documentary", label: "Documentary" },
  { key: "animation", label: "Animation" },
  { key: "family", label: "Family" },
] as const;

/**
 * The book genres (ADR 0025). The list matches the Kindle library: each genre is
 * one folder on the device. A book carries one or two keys, never more
 * (`MAX_BOOK_GENRES`). The first key is the primary genre and decides the
 * folder. `hint` tells the tagger what belongs in the genre.
 */
export const BOOK_GENRES = [
  { key: "space-opera", label: "Space Opera", hint: "adventure, war and politics among the stars: The Expanse, Red Rising, Old Man's War, Hyperion" },
  { key: "hard-sf", label: "Hard SF", hint: "science-driven problem solving and first contact: The Martian, Project Hail Mary, Rendezvous with Rama, Three-Body" },
  { key: "post-apocalyptic", label: "Post-Apocalyptic & Dystopia", hint: "collapse, survival, plagues, nuclear war, oppressive future societies: Station Eleven, Swan Song, Wool, Scythe" },
  { key: "ai-robots", label: "AI & Robots", hint: "artificial minds, androids and robots at the centre: Murderbot, Sea of Rust" },
  { key: "time-reality", label: "Time & Reality", hint: "time travel, loops, parallel worlds, altered memory: Recursion, Dark Matter, Replay" },
  { key: "weird", label: "Weird & Uncanny", hint: "strange, surreal, genre-bending fiction: Annihilation, Piranesi, Ubik, The City & The City" },
  { key: "fantasy", label: "Fantasy", hint: "magic and secondary worlds, epic, dark and progression fantasy: The Way of Kings, The Will of the Many" },
  { key: "horror", label: "Horror", hint: "fiction built to frighten: supernatural, folk and creature horror" },
  { key: "thriller-mystery", label: "Thriller & Mystery", hint: "suspense, crime, whodunits and psychological thrillers" },
  { key: "literary", label: "Literary", hint: "character-driven literary fiction" },
  { key: "classics", label: "Classics", hint: "older canonical works, roughly before 1980" },
  { key: "nonfiction", label: "Nonfiction", hint: "history, science, memoir, biography and essays" },
  { key: "graphic", label: "Graphic & Illustrated", hint: "graphic novels, comics and illustrated narratives" },
] as const;

/** A book carries one or two genres. The first is its primary genre. */
export const MAX_BOOK_GENRES = 2;

export const MOODS = [
  { key: "cozy", label: "Cozy" },
  { key: "funny", label: "Funny" },
  { key: "heartfelt", label: "Heartfelt" },
  { key: "dark", label: "Dark" },
  { key: "tense", label: "Tense" },
  { key: "eerie", label: "Eerie" },
  { key: "mind-bending", label: "Mind-bending" },
  { key: "slow-burn", label: "Slow burn" },
  { key: "epic", label: "Epic" },
  { key: "thought-provoking", label: "Thought-provoking" },
] as const;

export type WatchGenreKey = (typeof WATCH_GENRES)[number]["key"];
export type BookGenreKey = (typeof BOOK_GENRES)[number]["key"];
export type GenreKey = WatchGenreKey | BookGenreKey;
export type MoodKey = (typeof MOODS)[number]["key"];

export type TasteListEntry<K extends string = string> = {
  readonly key: K;
  readonly label: string;
};

/** A genre chip shows only when at least this many shelf items carry its key. */
export const TASTE_CHIP_MIN_COUNT = 2;

/** The genre list for a category. Other categories have an empty list. */
export function genreListForCategory(
  category: ItemCategory | null | undefined,
): readonly TasteListEntry<GenreKey>[] {
  if (category === "books") return BOOK_GENRES;
  if (category === "movies_and_tv") return WATCH_GENRES;
  return [];
}

export function isGenreKeyFor(
  category: ItemCategory | null | undefined,
  key: unknown,
): key is GenreKey {
  return typeof key === "string" && genreListForCategory(category).some((g) => g.key === key);
}

export function isMoodKey(key: unknown): key is MoodKey {
  return typeof key === "string" && MOODS.some((m) => m.key === key);
}

/** The label of a genre key, or null when the category list does not hold the key. */
export function genreLabel(category: ItemCategory | null | undefined, key: string): string | null {
  return genreListForCategory(category).find((g) => g.key === key)?.label ?? null;
}

/** The label of a mood key, or null when the key is unknown. */
export function moodLabel(key: string): string | null {
  return MOODS.find((m) => m.key === key)?.label ?? null;
}

/** The category of a shelf that has taste chips. Other shelves return null. */
export function tasteShelfCategory(
  shelfId: ShelfId | string | null | undefined,
): ItemCategory | null {
  if (shelfId === "books") return "books";
  if (shelfId === "watch") return "movies_and_tv";
  return null;
}
