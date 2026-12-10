// write_pm_update: Grok Bot's only write path. Header x-bot-secret: <space bot secret>.
// POST {space_id, batch_id, items:[...]}  -> 200 written | 409 already_written | 4xx error
import { createClient } from "npm:@supabase/supabase-js@2";
const VER = "write_pm_update-1";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const out = (status: number, body: unknown) =>
  new Response(JSON.stringify({ ...(body as object), ver: VER }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return out(405, { ok: false, error: "use_post" });
  const key = req.headers.get("x-bot-secret") ?? "";
  if (!key) return out(401, { ok: false, error: "missing x-bot-secret header" });
  let p: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 100000) return out(413, { ok: false, error: "too_big" });
    p = JSON.parse(raw);
    if (typeof p !== "object" || p === null || Array.isArray(p)) throw new SyntaxError();
  } catch { return out(400, { ok: false, error: "bad_json" }); }
  try {
    const { data, error } = await db.rpc("grok_write", { p: { ...p, key } });
    if (error) throw new Error(error.message);
    const { status, ...resp } = data as Record<string, unknown>;
    return out(Number(status) || 200, resp);
  } catch (e) {
    console.error(VER, e instanceof Error ? e.message : String(e));
    return out(500, { ok: false, error: "server_error" });
  }
});
