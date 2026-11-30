import { z } from "npm:zod@3";
import { authenticate, boundlesspay, config, corsHeaders, getCustomer, json, paymentError, PaymentError, requireFlow, verifyEnvironment } from "../_shared/boundlesspay.ts";
import { requireSecuritySession } from "../_shared/securitySession.ts";
const schema = z.object({ kind: z.enum(["naira_va", "crypto_address"]) });
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  { const gate = await requireSecuritySession(req); if (gate) return gate; }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { user, admin, staff } = await authenticate(req);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) throw new PaymentError("Choose a Naira or USDT receiving account");
    const c = await config(admin);
    requireFlow(c, parsed.data.kind === "naira_va" ? "fiat_deposit" : "crypto_deposit", staff);
    const { data: profile } = await admin.from("profiles").select("is_blocked,kyc_status").eq("id", user.id).single();
    if (!profile || profile.is_blocked || !["tier1", "tier2"].includes(profile.kyc_status)) throw new PaymentError("Identity verification required", 403);
    const { data: existing, error } = await admin.from("boundlesspay_accounts").select("*").eq("user_id", user.id).eq("kind", parsed.data.kind).eq("environment", c.environment).maybeSingle();
    if (error) throw error;
    if (existing?.status === "active") return json({ ...existing.details, environment: c.environment });
    const environment = c.environment === "live" ? "live" : "sandbox";
    const customer = await getCustomer(admin, user.id, environment, user.email);
    const kind = parsed.data.kind;
    const result = await boundlesspay(kind === "naira_va" ? "/virtual-accounts" : "/crypto/addresses", environment,
      kind === "naira_va" ? { customer_id: customer, currency: "NGN", account_type: "dedicated", reference: `opoll:${user.id}` } : { customer_id: customer, asset: "USDT", network: "BSC" }, `opoll:${environment}:${kind}:${user.id}`);
    if (kind === "crypto_address") {
      verifyEnvironment(result, environment);
      if (result.asset !== "USDT" || result.network !== "BSC" || !(environment === "live" ? /^0x[0-9a-fA-F]{40}$/ : /^0x[0-9a-zA-Z]{20,40}$/).test(result.address ?? "")) throw new PaymentError("Invalid BoundlessPay BSC address", 502);
    } else if (result.currency !== "NGN") throw new PaymentError("Invalid BoundlessPay bank account", 502);
    if (typeof result.id !== "string") throw new PaymentError("Receiving account identity missing", 502);
    if (result.customer_id && result.customer_id !== customer) throw new PaymentError("Receiving account owner mismatch", 502);
    const details = kind === "naira_va" ? { id: result.id, bank_name: result.bank_name, account_name: result.account_name, account_number: result.account_number, status: result.status } : { id: result.id, address: result.address, asset: "USDT", network: "BSC", status: result.status };
    const { error: saved } = await admin.from("boundlesspay_accounts").upsert({ user_id: user.id, environment, kind, external_id: result.id, customer_id: customer, details, status: result.status ?? "pending" }, { onConflict: "user_id,environment,kind" });
    if (saved) throw saved;
    return json({ ...details, environment });
  } catch (error) { return paymentError(error); }
});