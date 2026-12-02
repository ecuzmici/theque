import { describe, expect, it } from "vitest";

import { deriveGenreKeys } from "./derive-genres";

describe("deriveGenreKeys: movies_and_tv", () => {
  const cases: [string, string][] = [
    ["Horror", "horror"],
    ["Thriller", "thriller"],
    ["Mystery", "mystery"],
    ["Crime", "crime"],
    ["Sci-Fi", "scifi-fantasy"],
    ["Science Fiction", "scifi-fantasy"],
    ["Fantasy", "scifi-fantasy"],
    ["Sci-Fi & Fantasy", "scifi-fantasy"],
    ["Comedy", "comedy"],
    ["Action", "action-adventure"],
    ["Adventure", "action-adventure"],
    ["Action & Adventure", "action-adventure"],
    ["War", "war-history"],
    ["History", "war-history"],
    ["War & Politics", "war-history"],
    ["Romance", "romance"],
    ["Documentary", "documentary"],
    ["Animation", "animation"],
    ["Family", "family"],
    ["Kids", "family"],
  ];

  it.each(cases)("maps %s to %s", (label, key) => {
    expect(deriveGenreKeys("movies_and_tv", [label])).toEqual([key]);
  });

  it("maps Drama and the unmapped labels to nothing", () => {
    expect(
      deriveGenreKeys("movies_and_tv", [
        "Drama",
        "Reality",
        "TV Movie",
        "Music",
        "Western",
        "Soap",
        "Talk",
        "News",
      ]),
    ).toEqual([]);
  });

  it("keeps the other keys when Drama is present", () => {
    expect(deriveGenreKeys("movies_and_tv", ["Drama", "Crime", "Thriller"])).toEqual([
      "thriller",
      "crime",
    ]);
  });

  it("merges labels of one key into one result", () => {
    expect(deriveGenreKeys("movies_and_tv", ["Action", "Adventure", "Fantasy", "Sci-Fi"])).toEqual([
      "scifi-fantasy",
      "action-adventure",
    ]);
  });
});

describe("deriveGenreKeys: books (ADR 0025)", () => {
  const cases: [string, string[]][] = [
    ["Fantasy", ["fantasy"]],
    ["Urban Fantasy", ["fantasy"]],
    ["Epic Fantasy", ["fantasy"]],
    ["Space Opera", ["space-opera"]],
    ["Military Science Fiction", ["space-opera"]],
    ["Hard Science Fiction", ["hard-sf"]],
    ["First Contact", ["hard-sf"]],
    ["Dystopian", ["post-apocalyptic"]],
    ["Dystopia", ["post-apocalyptic"]],
    ["Post-Apocalyptic", ["post-apocalyptic"]],
    ["Apocalyptic", ["post-apocalyptic"]],
    ["Artificial Intelligence", ["ai-robots"]],
    ["Robots", ["ai-robots"]],
    ["Time Travel", ["time-reality"]],
    ["Alternate History", ["time-reality"]],
    ["Weird Fiction", ["weird"]],
    ["New Weird", ["weird"]],
    ["Horror", ["horror"]],
    ["Mystery", ["thriller-mystery"]],
    ["Crime", ["thriller-mystery"]],
    ["Thriller", ["thriller-mystery"]],
    ["Thrillers", ["thriller-mystery"]],
    ["Suspense", ["thriller-mystery"]],
    ["Literary Fiction", ["literary"]],
    ["Classics", ["classics"]],
    ["Nonfiction", ["nonfiction"]],
    ["Non-fiction", ["nonfiction"]],
    ["History", ["nonfiction"]],
    ["Science", ["nonfiction"]],
    ["Memoir", ["nonfiction"]],
    ["Biography", ["nonfiction"]],
    ["Essays", ["nonfiction"]],
    ["Graphic Novels", ["graphic"]],
    ["Comics", ["graphic"]],
  ];

  it.each(cases)("maps %s to %j", (label, keys) => {
    expect(deriveGenreKeys("books", [label])).toEqual(keys);
  });

  it("maps labels that name no single genre to nothing, so the tagger picks", () => {
    expect(
      deriveGenreKeys("books", [
        "Science Fiction",
        "Sci-fi",
        "Science Fiction & Fantasy",
        "Fiction",
        "Novels",
        "Young Adult",
        "Romance",
        "Adventure",
        "Humor",
      ]),
    ).toEqual([]);
  });

  it("splits a label on ' / ' and matches each part", () => {
    expect(deriveGenreKeys("books", ["Fiction / Fantasy / Epic"])).toEqual(["fantasy"]);
    expect(deriveGenreKeys("books", ["Fiction / Science Fiction / Dystopian"])).toEqual(["post-apocalyptic"]);
    expect(deriveGenreKeys("books", ["Fiction / Mystery / Thriller"])).toEqual(["thriller-mystery"]);
  });

  it("ignores case and surrounding spaces", () => {
    expect(deriveGenreKeys("books", ["  DYSTOPIAN "])).toEqual(["post-apocalyptic"]);
    expect(deriveGenreKeys("books", ["fiction /  fantasy "])).toEqual(["fantasy"]);
  });

  it("follows the list order and keeps two keys at most", () => {
    expect(deriveGenreKeys("books", ["Horror", "Dystopia", "Space Opera", "Fantasy"])).toEqual([
      "space-opera",
      "post-apocalyptic",
    ]);
  });

  it("does not match Object.prototype names", () => {
    expect(deriveGenreKeys("books", ["constructor", "__proto__", "toString"])).toEqual([]);
  });
});

describe("deriveGenreKeys: other input", () => {
  it("returns no keys for other categories", () => {
    expect(deriveGenreKeys("articles", ["Horror"])).toEqual([]);
    expect(deriveGenreKeys("recipes", ["Romance"])).toEqual([]);
    expect(deriveGenreKeys(null, ["Horror"])).toEqual([]);
    expect(deriveGenreKeys(undefined, ["Horror"])).toEqual([]);
  });

  it("returns no keys for input that is not an array", () => {
    expect(deriveGenreKeys("books", "Fantasy")).toEqual([]);
    expect(deriveGenreKeys("books", null)).toEqual([]);
    expect(deriveGenreKeys("books", undefined)).toEqual([]);
    expect(deriveGenreKeys("books", { 0: "Fantasy" })).toEqual([]);
  });

  it("skips entries that are not strings", () => {
    expect(deriveGenreKeys("books", [1, null, {}, "Fantasy"])).toEqual(["fantasy"]);
  });
});
