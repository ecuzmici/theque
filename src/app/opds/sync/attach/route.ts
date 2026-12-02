import { bookFileTarget } from "@/lib/book-file-access";
import { attachBookFile } from "@/lib/book-file/attach";
import { BOOK_UPLOAD_BUCKET, isOwnBookUploadPath } from "@/lib/book-upload-staging";
import { MAX_BOOK_FILE_BYTES } from "@/lib/input-limits";
import { authorizeSyncUpload } from "@/lib/opds/sync-upload";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Step 2 of a Kindle upload (docs/kindle-sync.md): take the staged EPUB, write
 * the item metadata into it, send it to Drive and record it on the item.
 * Body: `{ "path": "<path from step 1>" }`.
 */
export async function POST(req: Request) {
  const auth = await authorizeSyncUpload(req, "sync-attach");
  if (auth instanceof Response) return auth;

  let stagedPath: unknown;
  try {
    stagedPath = ((await req.json()) as { path?: unknown })?.path;
  } catch {
    return Response.json({ error: "missing_file" }, { status: 400 });
  }
  if (!isOwnBookUploadPath(stagedPath, auth.userId, auth.row.id)) {
    return Response.json({ error: "missing_file" }, { status: 400 });
  }

  const admin = createAdminClient();
  const staging = admin.storage.from(BOOK_UPLOAD_BUCKET);
  try {
    const { data: blob, error } = await staging.download(stagedPath);
    if (error || !blob) return Response.json({ error: "missing_file" }, { status: 400 });
    if (blob.size > MAX_BOOK_FILE_BYTES) return Response.json({ error: "file_too_large" }, { status: 413 });
    return await attachBookFile({
      source: new Uint8Array(await blob.arrayBuffer()),
      row: auth.row,
      userId: auth.userId,
      target: bookFileTarget(auth.userId),
      supabase: admin,
    });
  } finally {
    const { error } = await staging.remove([stagedPath]);
    if (error) console.error("[opds/sync/attach] staged_delete_failed:", error.message);
  }
}
