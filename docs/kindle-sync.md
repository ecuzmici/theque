# Kindle library sync

The KOReader plugin `koreader/theque.koplugin` makes the Kindle library match theque (ADR 0025). theque is the source of truth: change a genre or a status in theque, and the next sync changes the device.

## What the device shows

| Place on the device | Content |
|---|---|
| Home folder (`/mnt/us/documents`) | One folder per primary genre, for example `Space Opera/`. |
| Collections | **Up next** (newest first), **Finished**, **DNF**. Other collections stay as they are. |
| Book tags (Keywords) | The one or two genres of the book. |
| `.theque-removed/` | Books that left theque. Delete them by hand when you are sure. |
| `Not in theque/` | Book files in the home folder that theque does not know. Add them to theque or delete them. |

## Launcher layout

The plugin sets the layout once (it keeps `launcher_version` in its settings, so changes you make by hand afterwards stay):

- **Home**: Currently reading and an **Up next** cover row (a SimpleUI Featured Collection, `coll_row_theque`). A third section does not fit above the nav bar; the collection tiles are on the Collections tab.
- **Nav bar**: Home, Library, Collections, History, Stats. Settings is in the quick settings bar.
- **Library**: 4 × 4 covers, so the genre folders fit on one page. Sorted by series: series books in reading order, then the other books by title. Amazon's `Downloads` folder is hidden.

Series come from `structured.series` and `structured.series_index` in theque.

## When it syncs

- when the device connects to WiFi,
- when the device wakes up with WiFi on,
- every 15 minutes while the device is awake and online,
- **theque → Sync library now** in the tools menu.

It never syncs while a book is open, because it moves files.

## Install

1. Connect the Kindle by USB. Close KOReader.
2. Copy `koreader/theque.koplugin` to `koreader/plugins/` on the device.
3. Make `koreader/settings/theque.lua` on the device:

```lua
return {
    ["server"] = "https://theque.app",
    ["username"] = "emil",
    ["password"] = "bmly_...",
}
```

A version 1 settings file (`feed_url`, `known`) works too. The plugin reads the server from `feed_url` and drops `known`.

An optional `import_map` (file name in the home folder → theque item id) tells the first sync which device file belongs to which item. The plugin removes it after the first sync.

## The manifest

`GET /opds/sync`, HTTP Basic auth with a capture token as the password.

```json
{
  "version": 1,
  "folders": ["Space Opera", "…", "Unsorted"],
  "shelves": [{ "key": "up-next", "label": "Up next" }, { "key": "finished", "label": "Finished" }, { "key": "dnf", "label": "DNF" }],
  "books": [{
    "id": "…", "title": "The Tainted Cup", "authors": ["Robert Jackson Bennett"],
    "series": null, "series_index": null,
    "genres": ["Fantasy", "Thriller & Mystery"], "folder": "Fantasy",
    "shelf": "up-next", "rating": null, "added_at": "…",
    "file": { "url": "https://theque.app/opds/file/…", "sha256": "…", "bytes": 4661119, "uploaded_at": "…" }
  }]
}
```

`file` is null when theque has no file. The device then uploads its own copy:

1. `POST /opds/sync/upload-url?id=<item id>` → `{ path, signedUrl }`
2. `PUT <signedUrl>` with the EPUB
3. `POST /opds/sync/attach?id=<item id>` with `{ "path": "<path>" }`

## State on the device

`settings/theque.lua` keeps `books`: theque id → `{ path, uploaded_at, meta, upload_tried_at }`. `uploaded_at` tells the plugin when theque replaced a file. `meta` is a signature of the tags it last wrote. Delete `books` to make the plugin rebuild its state. It then needs an `import_map` again, or it moves every book to "Not in theque" and downloads theque's copies.
