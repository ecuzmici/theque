"use client";

import { useState } from "react";

import { BOOK_GENRES, genreLabel, MAX_BOOK_GENRES } from "@/lib/taste/taste-lists";
import { cn } from "@/lib/utils";

/**
 * The genres of a book: one or two from the fixed list (ADR 0025). The first
 * pick is the primary genre, the folder of the book on the Kindle. A pick
 * locks the genres, so enrichment never changes them again.
 */
export function BookGenrePicker({
  genreKeys,
  locked,
  onSave,
  className,
}: {
  genreKeys: string[];
  locked: boolean;
  /** Sends `{ genre_keys }`. Resolves false when the save fails. */
  onSave: (patch: { genre_keys: string[] }) => Promise<boolean>;
  className?: string;
}) {
  const [pending, setPending] = useState<string[] | null>(null);
  const [error, setError] = useState(false);
  const keys = pending ?? genreKeys.slice(0, MAX_BOOK_GENRES);
  const primary = keys[0] ? genreLabel("books", keys[0]) : null;

  async function toggle(key: string) {
    if (pending) return;
    let next: string[];
    if (keys.includes(key)) {
      next = keys.filter((k) => k !== key);
      if (next.length === 0) return; // A book keeps at least one genre.
    } else if (keys.length < MAX_BOOK_GENRES) {
      next = [...keys, key];
    } else {
      // Full: the new pick replaces the second genre.
      next = [keys[0]!, key];
    }
    setPending(next);
    setError(false);
    const ok = await onSave({ genre_keys: next });
    setPending(null);
    if (!ok) setError(true);
  }

  async function makePrimary(key: string) {
    if (pending || keys[0] === key) return;
    const next = [key, ...keys.filter((k) => k !== key)];
    setPending(next);
    setError(false);
    const ok = await onSave({ genre_keys: next });
    setPending(null);
    if (!ok) setError(true);
  }

  return (
    <section aria-label="Genres" className={cn("rounded-2xl border border-border bg-card/80 p-4 shadow-sm backdrop-blur", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium text-foreground">Genres</h2>
        <p className="text-xs text-muted-foreground">
          {primary ? `Kindle folder: ${primary}` : "Pick a genre"}
          {locked ? "" : " · auto"}
        </p>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Book genres">
        {BOOK_GENRES.map((genre) => {
          const index = keys.indexOf(genre.key);
          const selected = index >= 0;
          return (
            <button
              key={genre.key}
              type="button"
              aria-pressed={selected}
              disabled={pending !== null}
              title={genre.hint}
              onClick={() => void toggle(genre.key)}
              className={cn(
                "ks-pointer-coarse-min-hit inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-progress",
                selected
                  ? "border-foreground bg-foreground text-background"
                  : "border-border text-foreground/80 hover:border-foreground/50",
              )}
            >
              {selected ? <span className="font-mono text-[10px] opacity-70">{index + 1}</span> : null}
              {genre.label}
            </button>
          );
        })}
      </div>
      {keys.length === MAX_BOOK_GENRES ? (
        <p className="mt-2 text-xs text-muted-foreground">
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            disabled={pending !== null}
            onClick={() => void makePrimary(keys[1]!)}
          >
            Make {genreLabel("books", keys[1]!)} the primary genre
          </button>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          Could not save. Try again.
        </p>
      ) : null}
    </section>
  );
}
