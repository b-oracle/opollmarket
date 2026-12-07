import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { paymentEnvironment, type PaymentEnvironment } from "./boundlesspayPolicy.ts";

export { corsHeaders };
export class PaymentError extends Error {
  constructor(message: string, public status = 400, public providerCode?: string, public providerStatus?: number) { super(message); }
}
export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
export function paymentError(error: unknown) {
  return json({ error: error instanceof PaymentError ? error.message : "Payment could not be verified. Please retry or contact support." }, error instanceof PaymentError ? error.status : 502);
}
export function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new PaymentError("Payment service unavailable", 503);
  return createClient(url, key);
}
export async function authenticate(req: Request, staffOnly = false) {
  const authorization = req.headers.get("Authorization");
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!authorization?.startsWith("Bearer ") || !url || !anon) throw new PaymentError("Sign in required", 401);
  const client = createClient(url, anon, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new PaymentError("Sign in required", 401);
  const admin = adminClient();
  const { data: roles, error: roleError } = await admin.from("user_roles").select("role").eq("user_id", user.id);
  if (roleError) throw new PaymentError("Unable to check account permissions", 503);
  const staff = roles?.some(r => r.role === "admin" || r.role === "super_admin") ?? false;
  if (staffOnly && !staff) throw new PaymentError("Admin access required", 403);
  return { user, admin, client, staff };
}
export async function config(admin: ReturnType<typeof adminClient>) {
  const { data, error } = await admin.from("boundlesspay_config").select("*").eq("id", true).single();
  if (error || !data) throw new PaymentError("Payment settings unavailable", 503);
  return data;
}
export function requireFlow(c: Awaited<ReturnType<typeof config>>, flow: "crypto_deposit" | "fiat_deposit" | "crypto_withdrawal" | "fiat_withdrawal", staff: boolean) {
  if (!c[flow]) throw new PaymentError("BoundlessPay is not enabled for this payment", 409);
  if (c.environment === "sandbox" && !staff) throw new PaymentError("Test payments are available to staff only", 403);
  if (c.environment === "live" && !(c.connection_verified && c.webhook_verified && c.sandbox_verified)) throw new PaymentError("Live BoundlessPay payments are not ready", 409);
}
async function signRequest(secret: string, payload: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
}
export async function boundlesspay(path: string, environment: string, body?: unknown, idempotencyKey?: string): Promise<any> {
  // Accept either "keyId:keySecret" in BOUNDLESSPAY_API_KEY, or the Key ID there plus BOUNDLESSPAY_KEY_SECRET.
  const rawKey = (Deno.env.get("BOUNDLESSPAY_API_KEY") ?? "").trim().replace(/^Bearer\s+/i, "");
  const keySecret = (Deno.env.get("BOUNDLESSPAY_KEY_SECRET") ?? "").trim();
  const key = rawKey.includes(":") ? rawKey : (rawKey && keySecret ? `${rawKey}:${keySecret}` : "");
  if (!key) throw new PaymentError(rawKey ? "BoundlessPay Key secret is missing. Save the Key secret for this key." : "BoundlessPay credentials are not configured", 503);
  // Never expose any information derived from credentials.
  const expectedPrefix = environment === "live" ? "bp_live_" : "bp_test_";
  if (!key.startsWith(expectedPrefix)) throw new PaymentError("BoundlessPay credentials do not match the selected payment environment", 409);
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  if (body !== undefined) {
    if (!idempotencyKey) throw new PaymentError("Payment reference required");
    headers["Idempotency-Key"] = idempotencyKey;
  }
  const method = body === undefined ? "GET" : "POST";
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const signingSecret = Deno.env.get("BOUNDLESSPAY_SIGNING_SECRET")?.trim();
  if (!signingSecret) throw new PaymentError("BoundlessPay request signing secret is not configured", 503);
  // BoundlessPay requires every call to be signed: HMAC-SHA256 over "timestamp.nonce.METHOD./v1path.rawBody".
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const nonce = crypto.randomUUID();
  headers["X-BP-Timestamp"] = timestamp;
  headers["X-BP-Nonce"] = nonce;
  headers["X-BP-Signature"] = await signRequest(signingSecret, `${timestamp}.${nonce}.${method}./v1${path.split("?")[0]}.${rawBody}`);
  const response = await fetch(`https://business.boundlesspay.com/api/public/v1${path}`, {
    method, headers, body: body === undefined ? undefined : rawBody, signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    // Do not forward credential-bearing provider responses or log response bodies.
    const messages: Record<string, string> = {
      UNAUTHENTICATED: "BoundlessPay did not accept the saved credentials. Update the full API credential.",
      INVALID_CREDENTIALS: "BoundlessPay did not accept the saved credentials. Update the full API credential.",
      FORBIDDEN_SCOPE: "The BoundlessPay key needs permission for this payment product.",
      PRODUCT_NOT_ENABLED: "This payment product is not enabled by BoundlessPay.",
      business_pending_review: "BoundlessPay is still reviewing the business account.",
      IP_NOT_ALLOWED: "BoundlessPay requires the payment service IP to be allowed.",
      INSUFFICIENT_BALANCE: "The BoundlessPay payment balance is insufficient.",
      SIGNATURE_INVALID: "BoundlessPay rejected the request signature. Update the request signing secret.",
      REPLAY_DETECTED: "BoundlessPay rejected a repeated request. Please retry.",
      COMPLIANCE_BLOCKED: "Your Naira account needs BoundlessPay identity verification first. Please try again after it is approved.",
      ENVIRONMENT_MISMATCH: "BoundlessPay credentials do not match the selected payment environment.",
    };
    const providerText = String(data?.message ?? data?.error?.message ?? "").toLowerCase();
    let specific: string | undefined;
    if (providerText.includes("bank accounts are issued only after")) specific = "Naira bank transfer deposits are temporarily unavailable while our payment partner completes business verification. Please use USDT for now.";
    else if (providerText.includes("bpaytag")) specific = "BpayTag deposits are temporarily unavailable while our payment partner completes business verification.";
    else if (providerText.includes("verified business") || providerText.includes("identity check")) specific = "This payment option is temporarily unavailable while our payment partner completes business verification.";
    throw new PaymentError(messages[data?.code] ?? specific ?? "BoundlessPay could not complete this request. Review its payment dashboard.", response.status === 401 || response.status === 403 ? 503 : 502, typeof data?.code === "string" ? data.code : undefined, response.status);
  }
  return data;
}
export function verifyEnvironment(resource: Record<string, any>, environment: string) {
  if (paymentEnvironment(resource.livemode) !== environment) throw new PaymentError("Payment environment mismatch", 409);
}
export async function getCustomer(admin: ReturnType<typeof adminClient>, userId: string, environment: PaymentEnvironment, email?: string) {
  const { data: existing, error } = await admin.from("boundlesspay_accounts").select("external_id").eq("user_id", userId).eq("environment", environment).eq("kind", "customer").maybeSingle();
  if (error) throw error;
  if (existing) return existing.external_id;
  const { data: kyc, error: kycError } = await admin.from("kyc_submissions").select("full_name").eq("user_id", userId).eq("status", "approved").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (kycError) throw kycError;
  if (!kyc?.full_name) throw new PaymentError("Complete identity verification before generating a receiving account", 403);
  // Share only the verified name and account email needed to identify the customer, not KYC documents.
  const customer = await boundlesspay("/customers", environment, { external_customer_id: userId, customer_type: "individual", legal_name: kyc.full_name, email }, `opoll:${environment}:customer:${userId}`);
  if (typeof customer.id !== "string") throw new PaymentError("BoundlessPay did not return a customer identity", 502);
  const { error: saved } = await admin.from("boundlesspay_accounts").upsert({ user_id: userId, environment, kind: "customer", external_id: customer.id, customer_id: customer.id, details: {}, status: customer.status ?? "active" }, { onConflict: "user_id,environment,kind" });
  if (saved) throw saved;
  return customer.id;
}