import { z } from "npm:zod@3";
import { authenticate, boundlesspay, config, corsHeaders, json, paymentError, PaymentError, requireFlow, verifyEnvironment } from "../_shared/boundlesspay.ts";
import { decimalAmount, payoutState, withdrawalAmounts } from "../_shared/boundlesspayPolicy.ts";
import { requireSecuritySession } from "../_shared/securitySession.ts";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("banks") }),
  z.object({ action: z.literal("resolve"), bank_code: z.string().regex(/^\d{3,12}$/), account_number: z.string().regex(/^\d{10}$/) }),
  z.object({ action: z.literal("withdraw"), kind: z.enum(["fiat", "crypto"]), amount: z.number().positive().max(50000000), idempotency_key: z.string().uuid(), bank_code: z.string().regex(/^\d{3,12}$/).optional(), account_number: z.string().regex(/^\d{10}$/).optional(), wallet_address: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(), bpay_tag: z.string().regex(/^@?[A-Za-z0-9_.-]{2,40}$/).optional() }),
]);
function normalizeTag(tag: string) { return "@" + tag.trim().replace(/^@/, "").toLowerCase(); }
export function providerBody(payload: Record<string, any>) {
  if (payload.method !== "bpay_tag") return payload;
  return { tag: payload.tag, amount: payload.amount, currency: payload.currency, note: payload.note };
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  { const gate = await requireSecuritySession(req); if (gate) return gate; }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { user, admin, staff } = await authenticate(req);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) throw new PaymentError("Check the amount and payment destination");
    const input = parsed.data;
    const c = await config(admin);
    requireFlow(c, input.action === "withdraw" && input.kind === "crypto" ? "crypto_withdrawal" : "fiat_withdrawal", staff);
    if (input.action === "banks") { const list = await boundlesspay("/payouts/banks", c.environment); return json({ banks: list.data }); }
    if (input.action === "resolve") {
      const resolved = await boundlesspay("/payouts/resolve-account", c.environment, { bank_code: input.bank_code, account_number: input.account_number }, `resolve:${c.environment}:${input.bank_code}:${input.account_number}`);
      return json({ account_name: resolved.account_name });
    }
    const { data: existing, error: existingError } = await admin.from("boundlesspay_transfers").select("*").eq("user_id", user.id).eq("environment", c.environment).eq("idempotency_key", input.idempotency_key).maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      const destinationMatches = input.kind === "crypto" ? existing.request_payload.address === input.wallet_address : input.bpay_tag ? existing.request_payload.tag === normalizeTag(input.bpay_tag) : existing.request_payload.bank_code === input.bank_code && existing.request_payload.account_number === input.account_number;
      if (Number(existing.amount_usd) !== input.amount || existing.kind !== input.kind || !destinationMatches) throw new PaymentError("This payment reference is already in use", 409);
      return json({ success: existing.status !== "failed", pending: !["completed", "failed"].includes(existing.status), transfer_id: existing.id, status: existing.status, payout_rate: existing.payout_rate });
    }
    const { data: settings, error: settingsError } = await admin.from("commission_settings").select("withdrawal_fee_percent,naira_payout_markdown").limit(1).single();
    if (settingsError || !settings) throw new PaymentError("Payment limits unavailable", 503);
    let rate = 1;
    let payload: Record<string, any>;
    const isTag = input.kind === "fiat" && !!input.bpay_tag;
    if (isTag) {
      const quote = await boundlesspay("/rates/USD-NGN", c.environment);
      if (quote.base_currency !== "USD" || quote.quote_currency !== "NGN") throw new PaymentError("Naira payout quote unavailable", 503);
      rate = decimalAmount(quote.rate) * (1 - Number(settings.naira_payout_markdown ?? 0) / 100);
      const tag = normalizeTag(input.bpay_tag!);
      // "address" keeps the destination visible in withdrawal records; only tag/amount/currency/note are sent.
      payload = { method: "bpay_tag", tag, address: `bpaytag:${tag}`, currency: "NGN", note: "OPoll withdrawal" };
    } else if (input.kind === "fiat") {
      if (!input.bank_code || !input.account_number) throw new PaymentError("Bank details required");
      const resolved = await boundlesspay("/payouts/resolve-account", c.environment, { bank_code: input.bank_code, account_number: input.account_number }, `resolve:${c.environment}:${input.bank_code}:${input.account_number}`);
      if (!resolved.account_name || resolved.account_number !== input.account_number) throw new PaymentError("Bank account could not be verified");
      const quote = await boundlesspay("/rates/USD-NGN", c.environment);
      if (quote.base_currency !== "USD" || quote.quote_currency !== "NGN") throw new PaymentError("Naira payout quote unavailable", 503);
      rate = decimalAmount(quote.rate) * (1 - Number(settings.naira_payout_markdown ?? 0) / 100);
      payload = { currency: "NGN", bank_code: input.bank_code, account_number: input.account_number, account_name: resolved.account_name, narration: "OPoll withdrawal" };
    } else {
      if (!input.wallet_address) throw new PaymentError("BSC wallet address required");
      payload = { asset: "USDT", network: "BSC", address: input.wallet_address, narration: "OPoll withdrawal" };
    }
    const amounts = withdrawalAmounts(input.amount, Number(settings.withdrawal_fee_percent ?? 1), rate);
    payload.amount = amounts.payout.toFixed(2);
    // Funds and all user limits are reserved together under a per-user database lock.
    const { data: transfer, error: reserveError } = await admin.rpc("boundlesspay_reserve_withdrawal", { _user_id: user.id, _environment: c.environment, _kind: input.kind, _amount: input.amount, _payout_amount: amounts.payout, _payout_rate: rate, _idempotency_key: input.idempotency_key, _request_payload: payload });
    if (reserveError) throw new PaymentError(reserveError.message);
    if (!transfer?.id) throw new PaymentError("Withdrawal could not be reserved", 503);
    if (!transfer.is_new) return json({ success: true, pending: transfer.status !== "completed", transfer_id: transfer.id, status: transfer.status });
    try {
      const path = isTag ? "/bpay-transfers" : input.kind === "fiat" ? "/payouts" : "/crypto/withdrawals";
      const result = await boundlesspay(path, c.environment, providerBody(payload), `opoll:${c.environment}:withdraw:${user.id}:${input.idempotency_key}`);
      verifyEnvironment(result, c.environment);
      if (typeof result.id !== "string") throw new PaymentError("Payout confirmation missing", 502);
      const verified = await boundlesspay(`${path}/${encodeURIComponent(result.id)}`, c.environment);
      verifyEnvironment(verified, c.environment);
      if (verified.id !== result.id || verified.currency !== (input.kind === "fiat" ? "NGN" : "USDT") || decimalAmount(verified.amount) !== amounts.payout) throw new PaymentError("Payout confirmation mismatch", 502);
      const status = payoutState(verified.status);
      const { error: finishError } = await admin.rpc("boundlesspay_finish_withdrawal", { _transfer_id: transfer.id, _status: status, _external_id: result.id });
      if (finishError) throw finishError;
      return json({ success: status !== "failed", pending: status === "processing", status, transfer_id: transfer.id, payout_rate: rate, ngn_amount: input.kind === "fiat" ? amounts.payout : undefined });
    } catch {
      // An error or timeout is not proof of failure: never refund or send another payout.
      const { error } = await admin.rpc("boundlesspay_finish_withdrawal", { _transfer_id: transfer.id, _status: "unknown", _external_id: null });
      if (error) throw error;
      return json({ success: true, pending: true, status: "unknown", transfer_id: transfer.id, message: "Withdrawal awaiting verification; do not submit again." });
    }
  } catch (error) { return paymentError(error); }
});