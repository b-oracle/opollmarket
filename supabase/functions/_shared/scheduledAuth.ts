import { constantTimeEqual, verifyCronSecret } from "./cronAuth.ts";
import { verifyInternalOrAdmin } from "./internalAuth.ts";

/** Preserve existing scheduler credentials while denying ordinary sessions. */
export async function authorizeScheduledTask(req: Request, functionName: string, corsHeaders: Record<string, string>): Promise<Response | null> {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const bearer = req.headers.get("Authorization")?.replace(/^Bearer /, "");
  if (key && bearer && constantTimeEqual(bearer, key)) return null;
  if (req.headers.has("x-cron-secret")) {
    const result = verifyCronSecret(req, { functionName, corsHeaders });
    if (result.ok) return null;
    return result.response ?? new Response("Unauthorized", { status: 401, headers: corsHeaders });
  }
  const result = await verifyInternalOrAdmin(req, { functionName, corsHeaders });
  return result.ok ? null : result.response ?? new Response("Unauthorized", { status: 401, headers: corsHeaders });
}