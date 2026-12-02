import { buildSyncManifest } from "@/lib/opds/sync";
import { authenticateOpds, loadSyncBooks, OPDS_CACHE_CONTROL, requestOrigin } from "@/lib/opds/server";

/**
 * The Kindle sync manifest (docs/kindle-sync.md): every book in the library,
 * its genres, its shelf and its file. The theque KOReader plugin makes the
 * device match it.
 */
export async function GET(req: Request) {
  const auth = await authenticateOpds(req);
  if (auth instanceof Response) return auth;

  const rows = await loadSyncBooks(auth.userId);
  const manifest = buildSyncManifest(rows, requestOrigin(req), new Date().toISOString());
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": OPDS_CACHE_CONTROL },
  });
}
