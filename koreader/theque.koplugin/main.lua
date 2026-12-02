--[[--
theque library sync: make the Kindle library match theque.

theque is the source of truth (ADR 0025, docs/kindle-sync.md). The plugin reads
the sync manifest (`/opds/sync`) and makes the device match it:

  - one folder per primary genre in the home folder,
  - the collections "Up next", "Finished" and "DNF",
  - the title, authors, series and genre tags of each book (custom metadata,
    so the tags never depend on what is inside the EPUB),
  - a book in theque with a file and not on the device is downloaded,
  - a book that theque replaced is downloaded again (reading progress stays),
  - a book on the device that theque has no file for is uploaded to theque,
  - a book that left theque moves to `.theque-removed` (never deleted),
  - a file in the home folder that theque does not know moves to "Not in theque".

It runs when the device connects to WiFi, when it wakes up with WiFi on, every
15 minutes while it is awake and online, and from the menu. It never runs while
a book is open: it moves files, and the open book must stay where it is.

Settings live in `settings/theque.lua`: `server`, `username`, `password` (a
capture token), and the state it keeps itself (`books`: theque id → path).

@module koplugin.theque
--]]

local DataStorage = require("datastorage")
local DocSettings = require("docsettings")
local Event = require("ui/event")
local InfoMessage = require("ui/widget/infomessage")
local LuaSettings = require("luasettings")
local NetworkMgr = require("ui/network/manager")
local ReadCollection = require("readcollection")
local ReadHistory = require("readhistory")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local ffiUtil = require("ffi/util")
local http = require("socket.http")
local lfs = require("libs/libkoreader-lfs")
local logger = require("logger")
local ltn12 = require("ltn12")
local rapidjson = require("rapidjson")
local socket = require("socket")
local socketutil = require("socketutil")
local util = require("util")
local _ = require("gettext")

local CHECK_INTERVAL_SEC = 15 * 60
-- A wake-up and a WiFi connection often come together. One check covers both.
local MIN_GAP_SEC = 60
local MAX_DOWNLOADS_PER_SYNC = 25
local MAX_UPLOADS_PER_SYNC = 10
-- theque refuses a book file above 30 MB. A bigger book stays on the device only.
local MAX_UPLOAD_BYTES = 30 * 1024 * 1024
-- After an upload try, wait a day before the next one. theque lists the file
-- on the next sync after a good upload, so a second try is rare.
local UPLOAD_RETRY_SEC = 24 * 3600
local REMOVED_DIR = ".theque-removed"
local UNKNOWN_DIR = "Not in theque"
local BOOK_EXTENSIONS = { epub = true, mobi = true, azw3 = true, pdf = true, fb2 = true, cbz = true, djvu = true }

-- FileManager and ReaderUI each make an instance of the plugin. These values
-- are shared, so the instances never run two syncs at the same time.
local running = false
local last_check_at = 0

local Theque = WidgetContainer:extend{
    name = "theque",
    is_doc_only = false,
}

-- ---------------------------------------------------------------------------
-- Small helpers

--- A translated text with %1-style arguments.
local function T_(text, ...)
    return ffiUtil.template(_(text), ...)
end

--- rapidjson turns a JSON null into a sentinel that is truthy in Lua.
local function val(v)
    if v == nil or v == rapidjson.null then return nil end
    return v
end

local function openSettings()
    return LuaSettings:open(DataStorage:getSettingsDir() .. "/theque.lua")
end

local function homeDir()
    return (G_reader_settings:readSetting("home_dir") or "/mnt/us/documents"):gsub("/$", "")
end

local function isFile(path)
    return path and lfs.attributes(path, "mode") == "file"
end

local function dirname(path)
    return (path:match("^(.*)/[^/]*$")) or ""
end

local function basename(path)
    return (path:match("([^/]+)$")) or path
end

local function extension(path)
    return (basename(path):match("%.([^.]+)$") or ""):lower()
end

--- A path that does not exist yet: `name.epub`, then `name (2).epub`, ...
local function freePath(dir, name)
    local path = dir .. "/" .. name
    if not lfs.attributes(path, "mode") then return path end
    local stem, ext = name:match("^(.*)(%.[^.]+)$")
    stem, ext = stem or name, ext or ""
    for n = 2, 99 do
        path = dir .. "/" .. stem .. " (" .. n .. ")" .. ext
        if not lfs.attributes(path, "mode") then return path end
    end
    return nil
end

--- The folder name for a genre label. FAT32 refuses some characters.
local function folderName(label)
    local name = util.getSafeFilename(label or "Unsorted")
    return (name:gsub("%s+$", ""))
end

local function serverOf(settings)
    local server = settings:readSetting("server")
    if server then return (server:gsub("/$", "")) end
    -- Version 1 of the plugin kept the feed URL only.
    local feed = settings:readSetting("feed_url")
    return feed and feed:match("^(https?://[^/]+)") or "https://theque.app"
end

-- ---------------------------------------------------------------------------
-- HTTP

local function request(args)
    local sink = {}
    local timeout = args.file and socketutil.FILE_BLOCK_TIMEOUT or socketutil.LARGE_BLOCK_TIMEOUT
    local total = args.file and socketutil.FILE_TOTAL_TIMEOUT or socketutil.LARGE_TOTAL_TIMEOUT
    socketutil:set_timeout(timeout, total)
    local headers = args.headers or {}
    headers["Accept-Encoding"] = "identity"
    local code = socket.skip(1, http.request{
        url = args.url,
        method = args.method or "GET",
        headers = headers,
        source = args.source,
        sink = args.sink or ltn12.sink.table(sink),
        user = args.user,
        password = args.password,
    })
    socketutil:reset_timeout()
    return code, table.concat(sink)
end

local function getJson(url, auth)
    local code, body = request{ url = url, user = auth.user, password = auth.password }
    if code ~= 200 then return nil, "status " .. tostring(code) end
    local ok, data = pcall(rapidjson.decode, body)
    if not ok or type(data) ~= "table" then return nil, "bad json" end
    return data
end

local function postJson(url, auth, payload)
    local body = payload and rapidjson.encode(payload) or ""
    local code, text = request{
        url = url,
        method = "POST",
        headers = { ["Content-Type"] = "application/json", ["Content-Length"] = tostring(#body) },
        source = ltn12.source.string(body),
        user = auth.user,
        password = auth.password,
    }
    local ok, data = pcall(rapidjson.decode, text or "")
    return code, ok and type(data) == "table" and data or nil
end

--- Download to a temporary name first, so an interrupted download never
--- leaves a broken book behind.
local function downloadFile(url, path, auth)
    local tmp = path .. ".part"
    local file = io.open(tmp, "wb")
    if not file then return false end
    local code = request{
        url = url,
        sink = ltn12.sink.file(file),
        user = auth.user,
        password = auth.password,
        file = true,
    }
    local size = lfs.attributes(tmp, "size") or 0
    if code == 200 and size > 0 then
        if isFile(path) then os.remove(path) end
        if os.rename(tmp, path) then return true end
    end
    os.remove(tmp)
    logger.warn("theque: download failed", url, code)
    return false
end

--- Upload a device file to theque: a signed URL, a PUT to it, then attach.
local function uploadFile(server, id, path, auth)
    local size = lfs.attributes(path, "size") or 0
    local code, signed = postJson(server .. "/opds/sync/upload-url?id=" .. id, auth)
    if code ~= 200 or not signed or not val(signed.signedUrl) then
        return false, "upload-url " .. tostring(code)
    end
    local file = io.open(path, "rb")
    if not file then return false, "cannot read file" end
    local put_code = request{
        url = signed.signedUrl,
        method = "PUT",
        headers = {
            ["Content-Type"] = "application/epub+zip",
            ["Content-Length"] = tostring(size),
            ["x-upsert"] = "true",
        },
        source = ltn12.source.file(file),
        file = true,
    }
    if put_code ~= 200 then return false, "put " .. tostring(put_code) end
    local attach_code = postJson(server .. "/opds/sync/attach?id=" .. id, auth, { path = signed.path })
    if attach_code ~= 200 then return false, "attach " .. tostring(attach_code) end
    return true
end

-- ---------------------------------------------------------------------------
-- Device changes

--- Move a book with its sidecar (reading progress), history and collections,
--- the same steps the file browser takes for a rename.
local function moveBook(old_path, new_dir)
    if dirname(old_path) == new_dir then return old_path end
    util.makePath(new_dir)
    local new_path = freePath(new_dir, basename(old_path))
    if not new_path then return nil end
    local ok, err = os.rename(old_path, new_path)
    if not ok then
        logger.warn("theque: move failed", old_path, new_path, err)
        return nil
    end
    DocSettings.updateLocation(old_path, new_path)
    ReadHistory:updateItem(old_path, new_path)
    ReadCollection:updateItem(old_path, new_path)
    return new_path
end

--- The tags, title and authors from theque, written as KOReader custom
--- metadata. KOReader shows these over the values inside the EPUB.
local function writeCustomMetadata(path, book)
    local custom_file = DocSettings:findCustomMetadataFile(path)
    local custom = DocSettings.openSettingsFile(custom_file)
    if not custom_file then
        -- Keep a copy of the original values, as the book info dialog does.
        custom:saveSetting("doc_props", {})
    end
    local props = custom:readSetting("custom_props") or {}
    props.title = book.title
    props.authors = #book.authors > 0 and table.concat(book.authors, "\n") or nil
    props.keywords = #book.genres > 0 and table.concat(book.genres, "\n") or nil
    props.series = book.series
    props.series_index = book.series_index
    custom:saveSetting("custom_props", props)
    custom:flushCustomMetadata(path)
    UIManager:broadcastEvent(Event:new("InvalidateMetadataCache", path))
end

local function metaSignature(book)
    return table.concat({
        book.title or "",
        table.concat(book.authors, "|"),
        table.concat(book.genres, "|"),
        book.series or "",
        tostring(book.series_index or ""),
    }, "\31")
end

--- Rebuild the theque collections from the manifest. Other collections stay.
local function rebuildCollections(manifest, paths)
    local by_shelf = {}
    for _, shelf in ipairs(manifest.shelves) do by_shelf[shelf.key] = {} end
    for _, book in ipairs(manifest.books) do
        local path = paths[book.id]
        if path and by_shelf[book.shelf] then table.insert(by_shelf[book.shelf], book) end
    end
    -- Up next: newest first. Finished and DNF: by title.
    table.sort(by_shelf["up-next"] or {}, function(a, b) return (a.added_at or "") > (b.added_at or "") end)

    local updated = {}
    for order, shelf in ipairs(manifest.shelves) do
        local name = shelf.label
        if not ReadCollection.coll[name] then ReadCollection:addCollection(name) end
        ReadCollection.coll[name] = {}
        ReadCollection.coll_settings[name] = ReadCollection.coll_settings[name] or {}
        ReadCollection.coll_settings[name].order = order
        ReadCollection.coll_settings[name].collate = nil -- manual order
        for _, book in ipairs(by_shelf[shelf.key]) do
            local path = paths[book.id]
            if isFile(path) then ReadCollection:addItem(path, name) end
        end
        updated[name] = true
    end
    -- Keep the other collections (favorites, your own) after the theque ones.
    local n = #manifest.shelves
    for name, settings in pairs(ReadCollection.coll_settings) do
        if not updated[name] then
            n = n + 1
            settings.order = n
        end
    end
    ReadCollection:write()
end

--- The launcher layout (ADR 0025, docs/kindle-sync.md). Each step runs once:
--- the plugin keeps the last applied version, so a change you make by hand
--- afterwards stays.
---   1: collections in the nav bar and on Home.
---   2: Nav bar = Home, Library, Collections, History, Stats (Settings stays
---      in the quick settings bar). Library = 4 × 4 covers, series order.
---   3: Home = Currently reading and an Up next cover row. Three sections do
---      not fit above the nav bar on a Paperwhite; the collection tiles are
---      one tap away on the Collections tab.
local LAUNCHER_VERSION = 3
local UP_NEXT_ROW = "coll_row_theque" -- SimpleUI instance ids must hold "_row_"

local function applyLauncher(settings, shelves)
    local done = settings:readSetting("launcher_version") or 0
    if done >= LAUNCHER_VERSION then return end
    local ok, SUI = pcall(require, "infra/sui_store")
    if not ok or not SUI or not SUI.readSetting then return end
    local names = {}
    for _, shelf in ipairs(shelves) do table.insert(names, shelf.label) end

    if done < 1 then
        SUI:saveSetting("simpleui_hs_collections_enabled", true)
        SUI:saveSetting("simpleui_coll_list", names)
        SUI:saveSetting("simpleui_coll_sort_mode", "manual")
        SUI:saveSetting("simpleui_coll_excluded", { ReadCollection.default_collection_name })
    end

    if done < 2 then
        -- An Up next row: a SimpleUI "Featured Collection" instance.
        local instances = SUI:readSetting("simpleui_coll_row_instances") or {}
        local has_row = false
        for _, id in ipairs(instances) do if id == UP_NEXT_ROW then has_row = true end end
        if not has_row then table.insert(instances, UP_NEXT_ROW) end
        SUI:saveSetting("simpleui_coll_row_instances", instances)
        SUI:saveSetting("simpleui_hs_" .. UP_NEXT_ROW .. "_coll_name", names[1])
        SUI:saveSetting("simpleui_hs_" .. UP_NEXT_ROW .. "_enabled", true)

        local layout = SUI:readSetting("simpleui_layout")
        if type(layout) == "table" and type(layout.pages) == "table" and layout.pages[1] then
            layout.pages[1].modules = { "currently", UP_NEXT_ROW, "collections" }
            SUI:saveSetting("simpleui_layout", layout)
        end
        SUI:saveSetting("simpleui_hs_recent_enabled", false)

        SUI:saveSetting("simpleui_bar_tabs", { "homescreen", "home", "collections", "history", "stats_calendar" })

        -- Library: 4 × 4 covers. The 13 genre folders fit on one page.
        local ok_bim, BookInfoManager = pcall(require, "bookinfomanager")
        if ok_bim and BookInfoManager then
            BookInfoManager:saveSetting("nb_cols_portrait", 4)
            BookInfoManager:saveSetting("nb_rows_portrait", 4)
        end
        local ok_fc, FileChooser = pcall(require, "ui/widget/filechooser")
        if ok_fc and FileChooser then
            FileChooser.nb_cols_portrait = 4
            FileChooser.nb_rows_portrait = 4
        end
        -- Series order in a genre folder: series books in reading order, then
        -- the other books by title.
        G_reader_settings:saveSetting("collate", "series")
    end

    if done < 3 then
        local layout = SUI:readSetting("simpleui_layout")
        if type(layout) == "table" and type(layout.pages) == "table" and layout.pages[1] then
            layout.pages[1].modules = { "currently", UP_NEXT_ROW }
            SUI:saveSetting("simpleui_layout", layout)
        end
    end

    settings:saveSetting("launcher_version", LAUNCHER_VERSION)
    settings:flush()
    return true
end

--- Folders the library never shows. Amazon's "Downloads" holds store
--- downloads that KOReader cannot open.
local HIDDEN_DIRS = { "^Downloads$" }

local function hideDirs()
    local ok, FileChooser = pcall(require, "ui/widget/filechooser")
    if not ok or not FileChooser or type(FileChooser.exclude_dirs) ~= "table" then return end
    for _, pattern in ipairs(HIDDEN_DIRS) do
        local present = false
        for _, p in ipairs(FileChooser.exclude_dirs) do if p == pattern then present = true end end
        if not present then table.insert(FileChooser.exclude_dirs, pattern) end
    end
end

-- ---------------------------------------------------------------------------
-- The sync

--- Make the device match the manifest. Returns a report table.
local function reconcile(manifest, settings, auth, server, progress)
    local home = homeDir()
    local state = settings:readSetting("books") or {}
    local report = { moved = 0, downloaded = 0, updated = 0, uploaded = 0, removed = 0, unknown = 0, retagged = 0, failed = {} }
    local now = os.time()

    -- 1. Forget state entries whose file is gone.
    for id, entry in pairs(state) do
        if not isFile(entry.path) then state[id] = nil end
    end

    -- 2. One-time import map: device file name -> theque id.
    local import_map = settings:readSetting("import_map")
    if import_map then
        local claimed = {}
        for _, entry in pairs(state) do claimed[entry.path] = true end
        for name, id in pairs(import_map) do
            local path = home .. "/" .. name
            if not state[id] and isFile(path) and not claimed[path] then
                state[id] = { path = path }
                claimed[path] = true
            end
        end
        settings:delSetting("import_map")
        -- Version 1 of the plugin kept a list of known feed links. The state replaces it.
        settings:delSetting("known")
        settings:delSetting("feed_url")
    end

    local in_manifest = {}
    local downloads, uploads = {}, {}
    local paths = {}

    -- 3. Place, refresh and tag every book of the manifest.
    for _, book in ipairs(manifest.books) do
        book.series = val(book.series)
        book.series_index = val(book.series_index)
        book.file = val(book.file)
        in_manifest[book.id] = true
        local target_dir = home .. "/" .. folderName(book.folder)
        local entry = state[book.id]
        if entry then
            local new_path = moveBook(entry.path, target_dir)
            if new_path then
                if new_path ~= entry.path then report.moved = report.moved + 1 end
                entry.path = new_path
            end
            if book.file then
                if entry.uploaded_at and entry.uploaded_at ~= book.file.uploaded_at then
                    table.insert(downloads, { book = book, path = entry.path, replace = true })
                elseif not entry.uploaded_at then
                    -- The device copy came first (or was just uploaded). Adopt it.
                    entry.uploaded_at = book.file.uploaded_at
                end
            elseif (lfs.attributes(entry.path, "size") or 0) <= MAX_UPLOAD_BYTES
                and extension(entry.path) == "epub"
                and now - (entry.upload_tried_at or 0) > UPLOAD_RETRY_SEC then
                table.insert(uploads, { book = book, entry = entry })
            end
            paths[book.id] = entry.path
        elseif book.file then
            local author = book.authors[1]
            local name = book.title .. (author and (" - " .. author) or "") .. ".epub"
            util.makePath(target_dir)
            local path = freePath(target_dir, util.getSafeFilename(name, target_dir))
            if path then table.insert(downloads, { book = book, path = path }) end
        end
    end

    -- 4. Download new and replaced books.
    for i, job in ipairs(downloads) do
        if i > MAX_DOWNLOADS_PER_SYNC then break end
        if progress then progress(T_("Downloading %1 of %2", i, math.min(#downloads, MAX_DOWNLOADS_PER_SYNC))) end
        if downloadFile(job.book.file.url, job.path, auth) then
            local entry = state[job.book.id] or {}
            entry.path = job.path
            entry.uploaded_at = job.book.file.uploaded_at
            entry.meta = nil -- tag again
            state[job.book.id] = entry
            paths[job.book.id] = job.path
            if job.replace then
                report.updated = report.updated + 1
                UIManager:broadcastEvent(Event:new("InvalidateMetadataCache", job.path))
            else
                report.downloaded = report.downloaded + 1
            end
        else
            table.insert(report.failed, job.book.title)
        end
        settings:saveSetting("books", state)
        settings:flush()
    end

    -- 5. Upload device books that theque has no file for.
    for i, job in ipairs(uploads) do
        if i > MAX_UPLOADS_PER_SYNC then break end
        if progress then progress(T_("Sending %1 to theque", job.book.title)) end
        local ok, err = uploadFile(server, job.book.id, job.entry.path, auth)
        job.entry.upload_tried_at = now
        if ok then
            report.uploaded = report.uploaded + 1
            -- The next sync adopts theque's upload date without a download.
            job.entry.uploaded_at = nil
        else
            logger.warn("theque: upload failed", job.book.title, err)
        end
    end

    -- 6. Tags, title and authors.
    for _, book in ipairs(manifest.books) do
        local entry = state[book.id]
        if entry and isFile(entry.path) then
            local sig = metaSignature(book)
            if entry.meta ~= sig then
                writeCustomMetadata(entry.path, book)
                entry.meta = sig
                report.retagged = report.retagged + 1
            end
        end
    end

    -- 7. Books that left theque.
    for id, entry in pairs(state) do
        if not in_manifest[id] then
            if moveBook(entry.path, home .. "/" .. REMOVED_DIR) then report.removed = report.removed + 1 end
            state[id] = nil
        end
    end

    -- 8. Files in the home folder that theque does not know.
    local managed = {}
    for _, entry in pairs(state) do managed[entry.path] = true end
    -- List first, then move: a folder must not change while lfs.dir reads it.
    local strays = {}
    for name in lfs.dir(home) do
        local path = home .. "/" .. name
        if name:sub(1, 1) ~= "." and BOOK_EXTENSIONS[extension(name)] and isFile(path) and not managed[path] then
            table.insert(strays, path)
        end
    end
    for _, path in ipairs(strays) do
        if moveBook(path, home .. "/" .. UNKNOWN_DIR) then report.unknown = report.unknown + 1 end
    end

    -- 9. Collections.
    rebuildCollections(manifest, paths)

    -- 10. Remove empty genre folders.
    for _, folder in ipairs(manifest.folders) do
        local dir = home .. "/" .. folderName(folder)
        if lfs.attributes(dir, "mode") == "directory" then
            local empty = true
            for name in lfs.dir(dir) do
                if name ~= "." and name ~= ".." then empty = false break end
            end
            if empty then lfs.rmdir(dir) end
        end
    end

    settings:saveSetting("books", state)
    settings:saveSetting("last_sync", os.date("%Y-%m-%d %H:%M"))
    settings:flush()
    return report
end

local function reportText(report, count)
    local lines = {}
    local function add(n, text) if n > 0 then table.insert(lines, T_(text, n)) end end
    add(report.downloaded, "%1 new books")
    add(report.updated, "%1 books updated")
    add(report.moved, "%1 books moved to their genre")
    add(report.retagged, "%1 books retagged")
    add(report.uploaded, "%1 books sent to theque")
    add(report.removed, "%1 books left theque (moved to .theque-removed)")
    add(report.unknown, "%1 files not in theque (moved to \"Not in theque\")")
    if #report.failed > 0 then
        table.insert(lines, T_("Failed: %1", table.concat(report.failed, ", ")))
    end
    if #lines == 0 then return T_("theque: %1 books, all in sync.", count) end
    return _("theque sync") .. "\n\n" .. table.concat(lines, "\n")
end

-- ---------------------------------------------------------------------------
-- Plugin

local function refreshFileManager()
    local ok, FileManager = pcall(require, "apps/filemanager/filemanager")
    if ok and FileManager and FileManager.instance then
        FileManager.instance:onRefresh()
    end
end

function Theque:init()
    hideDirs()
    self.check_task = function() self:check(false) end
    self.ui.menu:registerToMainMenu(self)
    self:scheduleCheck(5)
end

function Theque:addToMainMenu(menu_items)
    menu_items.theque_sync = {
        text = _("theque"),
        sorting_hint = "tools",
        sub_item_table = {
            {
                text = _("Sync library now"),
                callback = function() self:check(true) end,
            },
            {
                text_func = function()
                    local last = openSettings():readSetting("last_sync")
                    return T_("Last sync: %1", last or _("never"))
                end,
                enabled_func = function() return false end,
            },
        },
    }
end

function Theque:scheduleCheck(delay)
    UIManager:unschedule(self.check_task)
    UIManager:scheduleIn(delay, self.check_task)
end

-- The handlers return nothing, so other plugins also get these events.
function Theque:onNetworkConnected() self:scheduleCheck(3) end
function Theque:onResume() self:scheduleCheck(5) end
function Theque:onSuspend() UIManager:unschedule(self.check_task) end
function Theque:onCloseWidget() UIManager:unschedule(self.check_task) end

function Theque:check(manual)
    UIManager:unschedule(self.check_task)
    if running then return end
    -- The sync moves files. It never runs while a book is open.
    if self.ui.document then
        if manual then
            UIManager:show(InfoMessage:new{ text = _("theque: close the book first, then sync from the library."), timeout = 4 })
        end
        return
    end
    if not manual and os.time() - last_check_at < MIN_GAP_SEC then
        self:scheduleCheck(CHECK_INTERVAL_SEC)
        return
    end
    if not (NetworkMgr:isConnected() and NetworkMgr:isOnline()) then
        if manual then
            UIManager:show(InfoMessage:new{ text = _("theque: turn on WiFi first."), timeout = 3 })
        end
        self:scheduleCheck(CHECK_INTERVAL_SEC)
        return
    end
    running = true
    last_check_at = os.time()
    local ok, result = pcall(self.sync, self, manual)
    running = false
    if not ok then
        logger.warn("theque: sync failed", result)
        if manual then
            UIManager:show(InfoMessage:new{ text = _("theque: sync failed.") .. "\n" .. tostring(result) })
        end
    end
    self:scheduleCheck(CHECK_INTERVAL_SEC)
end

function Theque:sync(manual)
    local settings = openSettings()
    local password = settings:readSetting("password")
    if not password then error("settings/theque.lua has no password") end
    local auth = { user = settings:readSetting("username") or "theque", password = password }
    local server = serverOf(settings)

    local manifest, err = getJson(server .. "/opds/sync", auth)
    if not manifest then error("manifest: " .. tostring(err)) end
    if manifest.version ~= 1 then error("unknown manifest version " .. tostring(manifest.version)) end

    local message
    local function progress(text)
        if message then UIManager:close(message) end
        message = InfoMessage:new{ text = "theque: " .. text }
        UIManager:show(message)
        UIManager:forceRePaint()
    end
    if manual or settings:readSetting("import_map") then progress(_("syncing library…")) end

    local report = reconcile(manifest, settings, auth, server, (manual or message) and progress or nil)
    local launcher_changed = applyLauncher(settings, manifest.shelves)
    if message then UIManager:close(message) end

    local changed = report.downloaded + report.updated + report.moved + report.removed + report.unknown + report.uploaded > 0
    if changed or report.retagged > 0 then refreshFileManager() end
    if manual or changed or launcher_changed or #report.failed > 0 then
        local text = reportText(report, #manifest.books)
        if launcher_changed then
            text = text .. "\n\n" .. _("The Home screen, nav bar and library have a new layout. Restart KOReader to see it.")
        end
        UIManager:show(InfoMessage:new{ text = text, timeout = (manual or launcher_changed) and nil or 6 })
    end
end

return Theque
