import "server-only";

import { bookFileTarget, canUseBookFile } from "@/lib/book-file-access";
import type { Database } from "@/lib/database.types";
import { isDriveConfigured } from "@/lib/drive/client";
import { authenticateOpds, opdsText } from "@/lib/opds/server";
import { rateLimit } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ItemRow = Database["public"]["Tables"]["items"]["Row"];

/**
 * The common checks of the two Kindle upload routes (ADR 0025): a capture token
 * in HTTP Basic auth, the book file allow-list, a rate limit, a configured
 * Drive folder, and a book item of the token owner named by `?id=`.
 */
export async function authorizeSyncUpload(
  req: Request,
  scope: string,
): Promise<{ userId: string; row: ItemRow } | Response> {
  const auth = await authenticateOpds(req);
  if (auth instanceof Response) return auth;
  if (!canUseBookFile(auth.userId)) return opdsText("Not found", 404);

  const rl = await rateLimit(`${scope}:${auth.userId}`, 40, 3600);
  if (!rl.ok) return opdsText("Too many requests", 429, { "Retry-After": String(rl.retryAfter ?? 60) });

  if (!isDriveConfigured(bookFileTarget(auth.userId))) return opdsText("Drive is not configured", 503);

  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!UUID.test(id)) return opdsText("Not found", 404);

  // The service role skips RLS. The user filter keeps the row private.
  const { data: row, error } = await createAdminClient()
    .from("items")
    .select("*")
    .eq("id", id)
    .eq("user_id", auth.userId)
    .eq("category", "books")
    .maybeSingle();
  if (error) console.error(`[${scope}] row_load_failed:`, error.message);
  if (!row) return opdsText("Not found", 404);

  return { userId: auth.userId, row };
}
