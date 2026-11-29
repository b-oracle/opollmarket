import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import {
  clientIpFrom, isAllowedSignupCountry, lookupCountry, MAX_TICKETS_PER_IP_PER_HOUR,
  newTicketToken, sha256Hex, SIGNUP_REGION_MESSAGE, SIGNUP_TICKET_TTL_MS,
} from "../_shared/signupRegion.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Public: issues a one-time sign-up pass only to visitors on a Nigerian connection.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const ip = clientIpFrom(req.headers);
    if (!ip) return json({ allowed: false, error: SIGNUP_REGION_MESSAGE }, 403);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await admin.from("signup_tickets").select("id", { count: "exact", head: true }).eq("ip", ip).gte("created_at", since);
    if ((count ?? 0) >= MAX_TICKETS_PER_IP_PER_HOUR) {
      return json({ allowed: false, error: "Too many sign-up attempts from this connection. Please try again later." }, 429);
    }

    const country = await lookupCountry(ip);
    if (!isAllowedSignupCountry(country)) {
      await admin.from("signup_tickets").insert({ token_hash: `denied:${crypto.randomUUID()}`, ip, country, source: "denied", expires_at: new Date().toISOString(), used_at: new Date().toISOString() });
      return json({ allowed: false, error: SIGNUP_REGION_MESSAGE }, 403);
    }

    const token = newTicketToken();
    const { error } = await admin.from("signup_tickets").insert({
      token_hash: await sha256Hex(token), ip, country, source: "web",
      expires_at: new Date(Date.now() + SIGNUP_TICKET_TTL_MS).toISOString(),
    });
    if (error) throw error;
    return json({ allowed: true, ticket: token });
  } catch (e) {
    console.error("signup-ticket failed", e);
    return json({ allowed: false, error: "Sign-up is temporarily unavailable. Please try again." }, 500);
  }
});
