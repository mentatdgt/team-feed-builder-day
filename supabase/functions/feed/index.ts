// feed: gated read (dashboard, Grok Bot) and Grok/owner writes for a team space.
// POST {op:"read", space, password | key, full?, since_id?}  -> dashboard state (+ turns when full)
// POST {op:"pm",   space, key, actor?: "grok"|"owner", update?, plan?, people?, override?}
import { createClient } from "npm:@supabase/supabase-js@2";

const VER = "feed-1";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const out = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return out(405, { ok: false, error: "use_post" });
  let p: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 40000) return out(413, { ok: false, error: "too_big" });
    p = JSON.parse(raw);
    if (typeof p !== "object" || p === null || Array.isArray(p)) throw new SyntaxError("not an object");
  } catch {
    return out(400, { ok: false, error: "bad_json" });
  }
  const fn = p.op === "pm" ? "pm_write" : p.op === "read" || p.op === undefined ? "feed_read" : null;
  if (!fn) return out(400, { ok: false, error: "bad_op" });
  try {
    const { data, error } = await db.rpc(fn, { p });
    if (error) throw new Error(error.message);
    const { status, ...resp } = data as Record<string, unknown>;
    return out(Number(status) || 200, { ...resp, ver: VER });
  } catch (e) {
    console.error(VER, e instanceof Error ? e.message : String(e));
    return out(500, { ok: false, error: "server_error" });
  }
});
