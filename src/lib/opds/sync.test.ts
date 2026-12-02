import { describe, expect, it } from "vitest";

import { buildSyncManifest, genreLabelsOf, shelfOf, type SyncBookRow, UNSORTED_FOLDER } from "./sync";

const ORIGIN = "https://theque.app";
const NOW = "2026-12-02T20:00:00.000Z";

function row(overrides: Partial<SyncBookRow> = {}): SyncBookRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    title: "The Tainted Cup (Shadow of the Leviathan, #1)",
    structured: { authors: ["Robert Jackson Bennett"] },
    genre_keys: ["fantasy", "thriller-mystery"],
    status: "want",
    dnf_at: null,
    done_at: null,
    rating_personal: null,
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-02T00:00:00.000Z",
    file_name: "Robert Jackson Bennett - The Tainted Cup.epub",
    file_bytes: 4661119,
    file_sha256: "a".repeat(64),
    file_uploaded_at: "2026-10-20T22:32:10.552Z",
    ...overrides,
  };
}

describe("shelfOf", () => {
  it("puts want and inbox books on Up next", () => {
    expect(shelfOf({ status: "want", dnf_at: null })).toBe("up-next");
    expect(shelfOf({ status: "inbox", dnf_at: null })).toBe("up-next");
  });

  it("splits done books into Finished and DNF", () => {
    expect(shelfOf({ status: "done", dnf_at: null })).toBe("finished");
    expect(shelfOf({ status: "done", dnf_at: "2026-11-01T00:00:00Z" })).toBe("dnf");
  });

  it("leaves dismissed books out", () => {
    expect(shelfOf({ status: "dismissed", dnf_at: null })).toBeNull();
  });
});

describe("genreLabelsOf", () => {
  it("keeps the primary genre first, drops unknown keys and keeps two at most", () => {
    expect(genreLabelsOf({ genre_keys: ["nope", "horror", "weird", "literary"] })).toEqual([
      "Horror",
      "Weird & Uncanny",
    ]);
  });
});

describe("buildSyncManifest", () => {
  it("maps a row onto a manifest book", () => {
    const manifest = buildSyncManifest([row()], ORIGIN, NOW);
    expect(manifest.version).toBe(1);
    expect(manifest.generated_at).toBe(NOW);
    expect(manifest.shelves.map((s) => s.label)).toEqual(["Up next", "Finished", "DNF"]);
    expect(manifest.folders).toContain("Space Opera");
    expect(manifest.folders.at(-1)).toBe(UNSORTED_FOLDER);
    expect(manifest.books).toEqual([
      {
        id: "11111111-1111-1111-1111-111111111111",
        title: "The Tainted Cup",
        authors: ["Robert Jackson Bennett"],
        series: null,
        series_index: null,
        genres: ["Fantasy", "Thriller & Mystery"],
        folder: "Fantasy",
        shelf: "up-next",
        rating: null,
        added_at: "2026-10-01T00:00:00.000Z",
        file: {
          url: "https://theque.app/opds/file/11111111-1111-1111-1111-111111111111",
          sha256: "a".repeat(64),
          bytes: 4661119,
          uploaded_at: "2026-10-20T22:32:10.552Z",
        },
      },
    ]);
  });

  it("lists a book without a file, so the device can send its own copy", () => {
    const [book] = buildSyncManifest(
      [row({ file_name: null, file_bytes: null, file_sha256: null, file_uploaded_at: null })],
      ORIGIN,
      NOW,
    ).books;
    expect(book?.file).toBeNull();
  });

  it("puts a book with no genre in the Unsorted folder", () => {
    const [book] = buildSyncManifest([row({ genre_keys: [] })], ORIGIN, NOW).books;
    expect(book?.folder).toBe(UNSORTED_FOLDER);
    expect(book?.genres).toEqual([]);
  });

  it("drops dismissed books and sorts by title", () => {
    const manifest = buildSyncManifest(
      [
        row({ id: "3", title: "Ubik" }),
        row({ id: "1", title: "Gone", status: "dismissed" }),
        row({ id: "2", title: "Abaddon's Gate", status: "done", dnf_at: "2026-11-01T00:00:00Z" }),
      ],
      ORIGIN,
      NOW,
    );
    expect(manifest.books.map((b) => [b.title, b.shelf])).toEqual([
      ["Abaddon's Gate", "dnf"],
      ["Ubik", "up-next"],
    ]);
  });

  it("keeps the series and its index", () => {
    const [book] = buildSyncManifest(
      [row({ structured: { authors: [], series: "Shadow of the Leviathan", series_index: "1" } })],
      ORIGIN,
      NOW,
    ).books;
    expect(book?.series).toBe("Shadow of the Leviathan");
    expect(book?.series_index).toBe(1);
  });
});
