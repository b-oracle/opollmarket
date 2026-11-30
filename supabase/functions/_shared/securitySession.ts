import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const gateCors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Content-Type": "application/json",
};

/** Decodes (without verifying) a JWT payload. Only use after the token was verified, or for routing decisions the DB re-checks. */
export function jwtPayload(authHeader: string | null): Record<string, unknown> | null {
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const part = token?.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    return JSON.parse(atob(b64));
  } catch {
    return null;
  }
}

export function sessionIdFromAuthHeader(authHeader: string | null): string | null {
  const sid = jwtPayload(authHeader)?.session_id;
  return typeof sid === "string" && /^[0-9a-f-]{36}$/i.test(sid) ? sid : null;
}

/** Records that the caller's current sign-in passed the PIN/2FA check. */
export async function markSecuritySessionVerified(
  admin: SupabaseClient,
  userId: string,
  authHeader: string | null,
): Promise<void> {
  const sessionId = sessionIdFromAuthHeader(authHeader);
  if (!sessionId) return;
  await admin.from("security_verified_sessions").upsert(
    { session_id: sessionId, user_id: userId, verified_at: new Date().toISOString() },
    { onConflict: "session_id" },
  );
}

/**
 * Refuses signed-in user sessions that have not passed the PIN/2FA check.
 * Service, scheduler and anonymous callers pass through to the function's own auth.
 */
export async function requireSecuritySession(req: Request): Promise<Response | null> {
  const authHeader = req.headers.get("Authorization");
  if (jwtPayload(authHeader)?.role !== "authenticated") return null;
  const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader! } },
    auth: { persistSession: false },
  });
  const { data, error } = await client.rpc("security_session_ok");
  if (!error && data === true) return null;
  return new Response(
    JSON.stringify({ error: "Security verification required", code: "security_verification_required" }),
    { status: 403, headers: gateCors },
  );
}
