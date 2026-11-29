import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { clientIpFrom, isAllowedSignupCountry, lookupCountry, SIGNUP_REGION_MESSAGE } from "../_shared/signupRegion.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const NEW_ACCOUNT_WINDOW_MS = 15 * 60 * 1000;

// Google sign-ups cannot carry a sign-up pass, so brand-new Google accounts are
// checked on first sign-in and removed when they were not created from Nigeria.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error } = await userClient.auth.getUser();
    if (error || !user) return json({ error: "Unauthorized" }, 401);

    const provider = user.app_metadata?.provider ?? "email";
    const isNew = Date.now() - new Date(user.created_at).getTime() < NEW_ACCOUNT_WINDOW_MS;
    if (provider === "email" || !isNew) return json({ allowed: true });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: prior } = await admin.from("signup_tickets").select("id").eq("used_by", user.id).maybeSingle();
    if (prior) return json({ allowed: true });

    const ip = clientIpFrom(req.headers);
    const country = ip ? await lookupCountry(ip) : null;
    const allowed = isAllowedSignupCountry(country);
    await admin.from("signup_tickets").insert({
      token_hash: `${provider}:${user.id}`, ip, country, source: allowed ? provider : "denied",
      expires_at: new Date().toISOString(), used_at: new Date().toISOString(), used_by: user.id, used_email: user.email?.toLowerCase() ?? null,
    });
    if (!allowed) {
      await admin.auth.admin.deleteUser(user.id);
      return json({ allowed: false, error: SIGNUP_REGION_MESSAGE }, 403);
    }
    return json({ allowed: true });
  } catch (e) {
    console.error("signup-region-check failed", e);
    return json({ allowed: true, checked: false });
  }
});
