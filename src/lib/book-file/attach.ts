import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { BookFileTarget } from "@/lib/book-file-access";
import type { Database, Json } from "@/lib/database.types";
import { deleteDriveFile, DriveError, uploadEpub } from "@/lib/drive/client";
import { buildKoboFilename, EPUB_EXTENSION, KEPUB_EXTENSION } from "@/lib/epub/filename";
import { epubPatchFromItem } from "@/lib/epub/from-item";
import { convertEpubToKepub, KepubConversionError } from "@/lib/epub/kepub";
import { EpubFormatError, readEpubMetadata, writeEpubMetadata } from "@/lib/epub/metadata";
import { MAX_BOOK_FILE_BYTES } from "@/lib/input-limits";

// Shared by the browser upload (POST /api/items/:id/file) and the Kindle
// upload (POST /opds/sync/upload). See ADR 0025.

/** Every zip file starts with these four bytes. An EPUB is a zip file. */
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

function fail(code: string, status: number): Response {
  return Response.json({ error: code }, { status });
}

/** Keep the Drive message and the Drive status in the log only. */
function reason(error: unknown): string {
  if (error instanceof DriveError) return `${error.code} (status ${error.status ?? "none"})`;
  if (error instanceof KepubConversionError) return error.message;
  if (error instanceof Error) return error.name;
  return "unknown error";
}

function hasZipMagic(bytes: Uint8Array): boolean {
  return ZIP_MAGIC.every((byte, index) => bytes[index] === byte);
}

/** `structured` is jsonb, so it can hold an array or a scalar. */
function asRecord(value: Json): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** Remove a file that no row points at. A leftover file must not fail the request. */
async function removeQuietly(driveId: string): Promise<void> {
  try {
    await deleteDriveFile(driveId);
  } catch (error) {
    console.error("[book-file] stale_delete_failed:", reason(error));
  }
}

/** Write the item metadata into the EPUB, send it to Drive and record it on the row. */
export async function attachBookFile({
  source,
  row,
  userId,
  target,
  supabase,
}: {
  source: Uint8Array;
  row: Database["public"]["Tables"]["items"]["Row"];
  userId: string;
  target: BookFileTarget;
  /** A client that may update the row: the session client or the service role. */
  supabase: SupabaseClient<Database>;
}): Promise<Response> {
  const id = row.id;
  if (source.byteLength > MAX_BOOK_FILE_BYTES) return fail("file_too_large", 413);
  // A file name proves nothing. Test the bytes.
  if (!hasZipMagic(source)) return fail("invalid_epub", 422);

  const structured = asRecord(row.structured);
  const patch = epubPatchFromItem({
    title: row.title,
    description: row.description,
    structured,
    genre_keys: row.genre_keys,
    mood_keys: row.mood_keys,
  });

  let bytes: Uint8Array;
  try {
    // Read the metadata first. The read confirms that the zip file is an EPUB.
    await readEpubMetadata(source);
    bytes = await writeEpubMetadata(source, patch);
  } catch (error) {
    if (error instanceof EpubFormatError) return fail("invalid_epub", 422);
    throw error;
  }

  // Convert to KEPUB. A Kobo shows a placeholder tile instead of the cover for
  // a plain EPUB. The converter skips a document that already holds Kobo spans,
  // so a second upload of the same book never wraps the text twice.
  //
  // The route does not test the size again here. MAX_BOOK_FILE_BYTES states what
  // a person may upload, and the conversion adds about one percent. A rejection
  // after a file that met the stated limit would confuse the user.
  //
  // The kindle target skips this step. KOReader opens a plain EPUB.
  if (target === "kobo") {
    let converted: Awaited<ReturnType<typeof convertEpubToKepub>>;
    try {
      converted = await convertEpubToKepub(bytes);
    } catch (error) {
      if (error instanceof EpubFormatError || error instanceof KepubConversionError) {
        console.error("[api/items/:id/file] conversion_failed:", reason(error));
        return fail("conversion_failed", 422);
      }
      throw error;
    }
    bytes = converted.bytes;

    if (converted.skipped.length > 0) {
      // Name the documents that keep no Kobo spans. The book still opens.
      console.warn(
        "[api/items/:id/file] conversion_partial:",
        converted.skipped.map((entry) => `${entry.path} (${entry.reason})`).join(", "),
      );
    }
  }

  // Build the file name from the same item data as the metadata patch, so the
  // name and the metadata agree. A Kobo name must carry `.kepub.epub`, because
  // the device reads a `.epub` name as a plain EPUB whatever the file holds.
  const name = buildKoboFilename(
    {
      // Take the title from the patch, not the row. The patch drops a series
      // the title repeats, so the name and the EPUB metadata agree.
      title: patch.title ?? null,
      authors: patch.creators ?? null,
      series: patch.series ?? null,
      seriesIndex: patch.seriesIndex ?? null,
    },
    target === "kobo" ? KEPUB_EXTENSION : EPUB_EXTENSION,
  );

  // Hash the bytes that go to Drive, not the bytes that came from the browser.
  // The metadata rewrite changes the file, so the digest must run after it.
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  let uploaded: { id: string; name: string };
  try {
    uploaded = await uploadEpub({ name, bytes, target });
  } catch (error) {
    console.error("[api/items/:id/file] upload_failed:", reason(error));
    return fail("upload_failed", 502);
  }

  const previousDriveId = row.file_drive_id;
  const uploadedAt = new Date().toISOString();

  // The constraint `items_file_columns_complete` accepts five values or five
  // nulls. Write all five columns in one statement.
  const { error: upErr } = await supabase
    .from("items")
    .update({
      file_drive_id: uploaded.id,
      file_name: uploaded.name,
      file_bytes: bytes.byteLength,
      file_sha256: sha256,
      file_uploaded_at: uploadedAt,
    })
    .eq("id", id)
    .eq("user_id", userId);

  if (upErr) {
    console.error("[api/items/:id/file] row_update_failed:", upErr.message);
    // The row still points at the previous file. No row points at the new file,
    // so remove it.
    await removeQuietly(uploaded.id);
    return fail("upload_failed", 502);
  }

  // Order: upload, then update the row, then delete the previous file. A failed
  // upload then keeps the previous file. A crash leaves a file that no row
  // points at. That file costs storage. A delete before the upload costs the
  // book.
  if (previousDriveId && previousDriveId !== uploaded.id) await removeQuietly(previousDriveId);

  return Response.json({
    file: { name: uploaded.name, bytes: bytes.byteLength, uploaded_at: uploadedAt },
  });
}
