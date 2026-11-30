import { z } from "npm:zod@3";
import { authenticate, boundlesspay, config, corsHeaders, json, paymentError, PaymentError, requireFlow } from "../_shared/boundlesspay.ts";
import { decimalAmount } from "../_shared/boundlesspayPolicy.ts";
import { MIN_DEPOSIT_NGN, MIN_DEPOSIT_USD, meetsDepositMinimum } from "../_shared/depositMinimums.ts";
import { requireSecuritySession } from "../_shared/securitySession.ts";
// One-time BoundlessPay checkout: crypto (USDT) or a temporary Naira account bound to the exact amount.
const schema = z.object({ method: z.enum(["crypto", "bank_transfer"]), amount: z.number().positive().max(100000000) });
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  { const gate = await requireSecuritySession(req); if (gate) return gate; }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { user, admin, staff } = await authenticate(req);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) throw new PaymentError("Enter a valid amount");
    const { method } = parsed.data;
    const amount = Math.round(parsed.data.amount * 100) / 100;
    const c = await config(admin);
    requireFlow(c, method === "crypto" ? "crypto_deposit" : "fiat_deposit", staff);
    const { data: profile } = await admin.from("profiles").select("is_blocked,kyc_status").eq("id", user.id).single();
    if (!profile || profile.is_blocked || !["tier1", "tier2"].includes(profile.kyc_status)) throw new PaymentError("Identity verification required", 403);
    const { data: s } = await admin.from("commission_settings").select("deposit_min_amount,deposit_max_amount").limit(1).single();
    const min = MIN_DEPOSIT_USD, max = Number(s?.deposit_max_amount ?? 50000);
    if (!meetsDepositMinimum(parsed.data.amount, method === "crypto" ? "USD" : "NGN")) throw new PaymentError(method === "crypto" ? "Minimum deposit is $2" : "Minimum Naira deposit is ₦2,000");
    if (method === "crypto" && (amount < min || amount > max)) throw new PaymentError(`Deposit between $${min} and $${max}`);
    if (method === "bank_transfer") {
      // Naira has its own native-currency floor; only the maximum is converted.
      const quote = await boundlesspay("/rates/USD-NGN", c.environment);
      const { data: m } = await admin.from("commission_settings").select("naira_rate_markup").limit(1).single();
      const rate = decimalAmount(String(quote.rate)) * (1 + Number(m?.naira_rate_markup ?? 0) / 100);
      const maxNgn = Math.floor(max * rate);
      if (amount < MIN_DEPOSIT_NGN || amount > maxNgn) throw new PaymentError(`Naira deposit must be between ₦${MIN_DEPOSIT_NGN.toLocaleString()} and ₦${maxNgn.toLocaleString()}`);
    }
    const environment = c.environment === "live" ? "live" : "sandbox";
    const reference = `OPOLL-${crypto.randomUUID().replace(/-/g, "").slice(0, 20).toUpperCase()}`;
    const body = method === "crypto"
      ? { method, amount: amount.toFixed(2), currency: "USD", assets: ["USDT"], expires_in_minutes: 60, reference, metadata: { user_id: user.id } }
      : { method, amount: amount.toFixed(2), currency: "NGN", expires_in_minutes: 60, reference, metadata: { user_id: user.id } };
    const session = await boundlesspay("/checkout-sessions", environment, body, `opoll:${environment}:checkout:${reference}`);
    if (typeof session.id !== "string" || session.reference !== reference || session.method !== method) throw new PaymentError("Invalid BoundlessPay checkout", 502);
    const i = session.instructions ?? {};
    const details = method === "crypto"
      ? { address: i.address, asset: "USDT", network: "BSC", pay_amount: i.amount ?? session.total_amount ?? session.amount, fee: session.fee_amount ?? null, hosted_url: i.hosted_url ?? null, checkout_url: session.checkout_url }
      : { bank_name: i.bank_name, account_name: i.account_name, account_number: i.account_number, pay_amount: i.amount ?? session.amount, checkout_url: session.checkout_url };
    const { error } = await admin.from("boundlesspay_checkouts").insert({ user_id: user.id, environment, method, session_id: session.id, reference, amount, currency: method === "crypto" ? "USD" : "NGN", details, status: session.status ?? "awaiting_payment", expires_at: session.expires_at ?? null });
    if (error) throw error;
    return json({ id: session.id, method, amount, status: session.status, expires_at: session.expires_at, ...details, environment });
  } catch (error) { return paymentError(error); }
});
