import type { ItemCategory } from "@/lib/database.types";

import {
  genreListForCategory,
  MAX_BOOK_GENRES,
  type BookGenreKey,
  type GenreKey,
  type WatchGenreKey,
} from "./taste-lists";

// Alias tables from ADR 0020, decision 1. Keys are lowercase.
// A label that maps to no key (for example "drama") has no row.

const WATCH_ALIASES: Record<string, WatchGenreKey | WatchGenreKey[]> = {
  horror: "horror",
  thriller: "thriller",
  mystery: "mystery",
  crime: "crime",
  "sci-fi": "scifi-fantasy",
  "science fiction": "scifi-fantasy",
  fantasy: "scifi-fantasy",
  "sci-fi & fantasy": "scifi-fantasy",
  comedy: "comedy",
  action: "action-adventure",
  adventure: "action-adventure",
  "action & adventure": "action-adventure",
  war: "war-history",
  history: "war-history",
  "war & politics": "war-history",
  romance: "romance",
  documentary: "documentary",
  animation: "animation",
  family: "family",
  kids: "family",
};

// Book aliases map only labels that name one genre of the list without doubt.
// "Science fiction" and "Fantasy & science fiction" name no single genre, so
// they map to nothing and the tagger picks the genre (ADR 0025).
const BOOK_ALIASES: Record<string, BookGenreKey | BookGenreKey[]> = {
  "space opera": "space-opera",
  "military science fiction": "space-opera",
  "hard science fiction": "hard-sf",
  "first contact": "hard-sf",
  "post-apocalyptic": "post-apocalyptic",
  "post apocalyptic": "post-apocalyptic",
  apocalyptic: "post-apocalyptic",
  dystopian: "post-apocalyptic",
  dystopia: "post-apocalyptic",
  "artificial intelligence": "ai-robots",
  robots: "ai-robots",
  "time travel": "time-reality",
  "alternate history": "time-reality",
  "weird fiction": "weird",
  "new weird": "weird",
  fantasy: "fantasy",
  "epic fantasy": "fantasy",
  "high fantasy": "fantasy",
  "dark fantasy": "fantasy",
  "urban fantasy": "fantasy",
  horror: "horror",
  mystery: "thriller-mystery",
  crime: "thriller-mystery",
  thriller: "thriller-mystery",
  thrillers: "thriller-mystery",
  suspense: "thriller-mystery",
  "psychological thriller": "thriller-mystery",
  "literary fiction": "literary",
  classics: "classics",
  nonfiction: "nonfiction",
  "non-fiction": "nonfiction",
  history: "nonfiction",
  science: "nonfiction",
  memoir: "nonfiction",
  biography: "nonfiction",
  "biography & autobiography": "nonfiction",
  essays: "nonfiction",
  "graphic novels": "graphic",
  "graphic novel": "graphic",
  comics: "graphic",
  "comics & graphic novels": "graphic",
};

function normalize(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Map raw genre labels (for example `structured.genres`) to genre keys.
 * The match ignores case and surrounding spaces. A label with " / " is split
 * and each part is matched. The result has no duplicates and follows the
 * order of the category list. Only books and movies_and_tv return keys.
 */
export function deriveGenreKeys(
  category: ItemCategory | null | undefined,
  rawGenres: unknown,
): GenreKey[] {
  const aliases =
    category === "books" ? BOOK_ALIASES : category === "movies_and_tv" ? WATCH_ALIASES : null;
  if (!aliases || !Array.isArray(rawGenres)) return [];

  const found = new Set<string>();
  for (const raw of rawGenres) {
    if (typeof raw !== "string") continue;
    for (const part of raw.split(" / ")) {
      const name = normalize(part);
      if (!Object.hasOwn(aliases, name)) continue;
      const target = aliases[name];
      for (const key of Array.isArray(target) ? target : [target]) found.add(key);
    }
  }

  const keys = genreListForCategory(category)
    .map((g) => g.key)
    .filter((key) => found.has(key));
  return category === "books" ? keys.slice(0, MAX_BOOK_GENRES) : keys;
}
