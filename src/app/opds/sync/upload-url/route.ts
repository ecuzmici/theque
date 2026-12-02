import { randomUUID } from "node:crypto";

import { BOOK_UPLOAD_BUCKET, bookUploadPath } from "@/lib/book-upload-staging";
import { authorizeSyncUpload } from "@/lib/opds/sync-upload";
import { OPDS_CACHE_CONTROL } from "@/lib/opds/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Step 1 of a Kindle upload (docs/kindle-sync.md): a signed URL in the staging
 * bucket. The device PUTs the EPUB there, because a Vercel Function refuses a
 * request body above 4.5 MB. Step 2 is POST /opds/sync/attach.
 */
export async function POST(req: Request) {
  const auth = await authorizeSyncUpload(req, "sync-upload-url");
  if (auth instanceof Response) return auth;

  const path = bookUploadPath(auth.userId, auth.row.id, randomUUID());
  const { data, error } = await createAdminClient().storage.from(BOOK_UPLOAD_BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("[opds/sync/upload-url] sign_failed:", error?.message ?? "no data");
    return Response.json({ error: "upload_failed" }, { status: 502 });
  }
  return Response.json({ path, signedUrl: data.signedUrl }, { headers: { "Cache-Control": OPDS_CACHE_CONTROL } });
}
