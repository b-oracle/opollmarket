import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return reply({ error: "Recording service unavailable" }, 503);
  const bearer = req.headers.get("Authorization")?.replace(/^Bearer /, "");
  if (!bearer) return reply({ error: "Authentication required" }, 401);
  const admin = createClient(url, key);
  const { data: auth, error: authError } = await admin.auth.getUser(bearer);
  if (authError || !auth.user) return reply({ error: "Authentication required" }, 401);
  try {
    const { space_id } = await req.json();
    const { data: space } = await admin.from("spaces").select("id,host_id,recording_url")
      .eq("id", space_id).eq("host_id", auth.user.id).maybeSingle();
    if (!space) return reply({ error: "Recording not found" }, 403);
    if (space.recording_url) {
      const marker = "/space-recordings/";
      const stored = space.recording_url;
      const path = stored.includes(marker) ? stored.slice(stored.indexOf(marker) + marker.length).split("?")[0] : stored.replace(/^\/+/, "").split("?")[0];
      // Only the host's own recording objects can be removed.
      if (!path.startsWith(`${space.host_id}/`) || path.includes("..")) return reply({ error: "Invalid recording reference" }, 400);
      const { error } = await admin.storage.from("space-recordings").remove([path]);
      if (error) return reply({ error: "Could not delete recording" }, 500);
    }
    let update = admin.from("spaces").update({ recording_url: null, is_recorded: false })
      .eq("id", space.id).eq("host_id", auth.user.id);
    update = space.recording_url ? update.eq("recording_url", space.recording_url) : update.is("recording_url", null);
    const { data: updated, error } = await update.select("id").maybeSingle();
    if (error) return reply({ error: "Could not update recording" }, 500);
    if (!updated) return reply({ error: "Recording changed; retry deletion" }, 409);
    return reply({ success: true });
  } catch {
    return reply({ error: "Could not delete recording" }, 400);
  }
});