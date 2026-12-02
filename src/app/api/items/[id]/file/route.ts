import { getSessionUserOrNull } from "@/lib/auth/session-user";
import { bookFileTarget, canUseBookFile } from "@/lib/book-file-access";
import { BOOK_UPLOAD_BUCKET, isOwnBookUploadPath } from "@/lib/book-upload-staging";
import { deleteDriveFile, DriveError, isDriveConfigured } from "@/lib/drive/client";
import { attachBookFile } from "@/lib/book-file/attach";
import { MAX_BOOK_FILE_BYTES } from "@/lib/input-limits";
import { rateLimit } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * The multipart wrapper adds a boundary, a header block and a file name to the
 * body. The early size test allows for that. The exact test runs on the file.
 */
const MULTIPART_OVERHEAD_BYTES = 8 * 1024;

function fail(code: string, status: number): Response {
  return Response.json({ error: code }, { status });
}

/** Keep the Drive message and the Drive status in the log only. */
function reason(error: unknown): string {
  if (error instanceof DriveError) return `${error.code} (status ${error.status ?? "none"})`;
  if (error instanceof Error) return error.name;
  return "unknown error";
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUserOrNull();
  if (!user) return fail("unauthorized", 401);

  // Answer 404 for a user who is not on the allow-list, the same answer as for
  // a hidden row. The route does not tell other users that the feature exists.
  if (!canUseBookFile(user.id)) return fail("not_found", 404);

  const rl = await rateLimit(`book-file:${user.id}`, 20, 3600);
  if (!rl.ok) {
    return Response.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter ?? 3600) } },
    );
  }

  // Test the configuration first. Without Drive the upload cannot finish, so the
  // route must not spend memory and time on the file. Each target needs its own
  // folder. A kindle upload never falls back to the public Kobo folder.
  const target = bookFileTarget(user.id);
  if (!isDriveConfigured(target)) return fail("drive_not_configured", 503);

  // Stop an oversized body before the route reads it into memory.
  const declaredBytes = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_BOOK_FILE_BYTES + MULTIPART_OVERHEAD_BYTES) {
    return fail("file_too_large", 413);
  }

  const { id } = await ctx.params;
  const supabase = await createClient();

  const { data: row, error: loadErr } = await supabase.from("items").select("*").eq("id", id).maybeSingle();

  // RLS hides the rows of other users. Answer 404 for a hidden row too, because
  // 403 tells the caller that the item exists.
  if (loadErr || !row || row.user_id !== user.id) return fail("not_found", 404);

  // A JSON body names a file in the staging bucket. The browser sends files that
  // way, because a Vercel Function refuses a body above 4.5 MB. A multipart body
  // carries the file itself.
  if (req.headers.get("content-type")?.startsWith("application/json")) {
    let stagedPath: unknown;
    try {
      stagedPath = ((await req.json()) as { path?: unknown })?.path;
    } catch {
      return fail("missing_file", 400);
    }
    if (!isOwnBookUploadPath(stagedPath, user.id, id)) return fail("missing_file", 400);

    const staging = createAdminClient().storage.from(BOOK_UPLOAD_BUCKET);
    try {
      const { data: blob, error: downloadErr } = await staging.download(stagedPath);
      if (downloadErr || !blob) return fail("missing_file", 400);
      if (blob.size > MAX_BOOK_FILE_BYTES) return fail("file_too_large", 413);
      return await attachBookFile({ source: new Uint8Array(await blob.arrayBuffer()), row, userId: user.id, target, supabase });
    } finally {
      // The staged copy has no use after this request. A leftover copy costs
      // storage only, so a failed delete does not fail the request.
      const { error: removeErr } = await staging.remove([stagedPath]);
      if (removeErr) console.error("[api/items/:id/file] staged_delete_failed:", removeErr.message);
    }
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("missing_file", 400);
  }

  const file = form.get("file");
  if (!(file instanceof Blob)) return fail("missing_file", 400);
  if (file.size > MAX_BOOK_FILE_BYTES) return fail("file_too_large", 413);

  return attachBookFile({ source: new Uint8Array(await file.arrayBuffer()), row, userId: user.id, target, supabase });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUserOrNull();
  if (!user) return fail("unauthorized", 401);
  if (!canUseBookFile(user.id)) return fail("not_found", 404);

  const { id } = await ctx.params;
  const supabase = await createClient();

  const { data: row, error: loadErr } = await supabase.from("items").select("*").eq("id", id).maybeSingle();

  if (loadErr || !row || row.user_id !== user.id) return fail("not_found", 404);

  // The goal state is that the item has no file. A row without a file already
  // has that state.
  if (!row.file_drive_id) return Response.json({ file: null });

  if (!isDriveConfigured()) return fail("drive_not_configured", 503);

  try {
    await deleteDriveFile(row.file_drive_id);
  } catch (error) {
    console.error("[api/items/:id/file] delete_failed:", reason(error));
    // Keep the columns. Drive still holds the file, and the reader still shows
    // the book. Cleared columns lose the file id, so nobody can remove the file
    // later. The user can send the request again.
    return fail("delete_failed", 502);
  }

  // Drive no longer holds the file. Clear all five columns in one statement.
  const { error: upErr } = await supabase
    .from("items")
    .update({
      file_drive_id: null,
      file_name: null,
      file_bytes: null,
      file_sha256: null,
      file_uploaded_at: null,
    })
    .eq("id", id)
    .eq("user_id", user.id);

  if (upErr) {
    console.error("[api/items/:id/file] row_clear_failed:", upErr.message);
    // A second request repeats the work. Drive answers 404 for the file, which
    // counts as success, and the update runs again.
    return fail("delete_failed", 502);
  }

  return Response.json({ file: null });
}
