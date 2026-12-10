// read_turns: Grok Bot's READ_URL. GET ?space_id=<uuid>&after=<turn_id>, header x-bot-secret.
// Returns up to 100 turns with turn_id > after, and more=true if there are more.
import { createClient } from "npm:@supabase/supabase-js@2";
const VER = "read_turns-1";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const out = (status: number, body: unknown) =>
  new Response(JSON.stringify({ ...(body as object), ver: VER }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "GET") return out(405, { ok: false, error: "use_get" });
  const key = req.headers.get("x-bot-secret") ?? "";
  if (!key) return out(401, { ok: false, error: "missing x-bot-secret header" });
  const u = new URL(req.url);
  try {
    const { data, error } = await db.rpc("grok_read", { p: { space_id: u.searchParams.get("space_id") ?? "", after: u.searchParams.get("after") ?? "0", key } });
    if (error) throw new Error(error.message);
    const { status, ...resp } = data as Record<string, unknown>;
    return out(Number(status) || 200, resp);
  } catch (e) {
    console.error(VER, e instanceof Error ? e.message : String(e));
    return out(500, { ok: false, error: "server_error" });
  }
});
