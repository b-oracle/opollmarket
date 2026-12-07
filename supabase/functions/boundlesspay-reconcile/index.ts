import { z } from "npm:zod@3";
import { authenticate, boundlesspay, config, corsHeaders, json, paymentError, PaymentError, verifyEnvironment } from "../_shared/boundlesspay.ts";
import { decimalAmount, isTerminalPayoutRefusal, payoutState } from "../_shared/boundlesspayPolicy.ts";
import { processCheckoutEvent, processDepositEvent } from "../_shared/boundlesspayDeposits.ts";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("event"), event_id: z.string().min(1).max(200) }),
  z.object({ action: z.literal("checkout_event"), event_id: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/) }),
  z.object({ action: z.literal("checkout"), checkout_id: z.string().uuid() }),
  z.object({ action: z.literal("transfer"), transfer_id: z.string().uuid() }),
  z.object({ action: z.literal("simulate"), kind: z.enum(["fiat", "crypto"]), amount: z.number().positive().max(50000), idempotency_key: z.string().uuid() }),
]);
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { admin, user } = await authenticate(req, true);
    const input = schema.safeParse(await req.json());
    if (!input.success) throw new PaymentError("Choose a valid payment to re-check");
    const c = await config(admin);
    const action = input.data;
    if (action.action === "event") return json(await processDepositEvent(admin, action.event_id));
    if (action.action === "checkout_event") {
      // Re-fetch the provider event; processCheckoutEvent re-verifies the session before crediting (idempotent).
      const event = await boundlesspay(`/webhook-events/${encodeURIComponent(action.event_id)}`, c.environment);
      if (event.id !== action.event_id || !["checkout_session.paid", "checkout_session.overpaid"].includes(event.type)) throw new PaymentError("Not a paid checkout event", 409);
      return json(await processCheckoutEvent(admin, event));
    }
    if (action.action === "checkout") {
      // Re-fetch provider evidence; currency minimums, block, KYC, max and daily limits still apply. Credits are keyed on the checkout to prevent duplicates.
      const { data: row, error } = await admin.from("boundlesspay_checkouts").select("id,session_id,environment").eq("id", action.checkout_id).single();
      if (error || !row || row.environment !== c.environment) throw new PaymentError("Checkout not found in this environment", 404);
      const result = await processCheckoutEvent(admin, { id: `staff_recheck_${row.session_id}`, type: "checkout_session.paid", resource_id: row.session_id }, true);
      return json({ ...result, message: "Checkout verified as paid and credited" });
    }
    if (action.action === "simulate") {
      if (c.environment !== "sandbox") throw new PaymentError("Simulation is only available in sandbox", 403);
      const { data: account, error } = await admin.from("boundlesspay_accounts").select("external_id,customer_id").eq("user_id", user.id).eq("environment", "sandbox").eq("kind", action.kind === "fiat" ? "naira_va" : "crypto_address").single();
      if (error || !account) throw new PaymentError("Generate your test receiving account first");
      const body = action.kind === "fiat" ? { virtual_account_id: account.external_id, amount: action.amount.toFixed(2) } : { customer_id: account.customer_id, asset: "USDT", network: "BSC", amount: action.amount.toFixed(2) };
      const result = await boundlesspay(action.kind === "fiat" ? "/sandbox/deposits" : "/sandbox/crypto-deposits", "sandbox", body, `opoll:simulate:${user.id}:${action.idempotency_key}`);
      return json({ simulated: true, id: result.id, message: "Test deposit submitted; credit is recorded only after the signed notification is verified." });
    }
    const { data: transfer, error } = await admin.from("boundlesspay_transfers").select("*").eq("id", action.transfer_id).single();
    if (error || !transfer || transfer.environment !== c.environment) throw new PaymentError("Payment not found in this environment", 404);
    if (["completed", "failed"].includes(transfer.status)) return json({ status: transfer.status });
    const isTag = transfer.request_payload?.method === "bpay_tag";
    const path = isTag ? "/bpay-transfers" : transfer.kind === "fiat" ? "/payouts" : "/crypto/withdrawals";
    const body = isTag ? { tag: transfer.request_payload.tag, amount: transfer.request_payload.amount, currency: transfer.request_payload.currency, note: transfer.request_payload.note } : transfer.request_payload;
    // Re-submit only the exact stored payload with the original provider idempotency key.
    let result: any;
    try {
      result = transfer.external_id ? await boundlesspay(`${path}/${encodeURIComponent(transfer.external_id)}`, c.environment) : await boundlesspay(path, c.environment, body, `opoll:${c.environment}:withdraw:${transfer.user_id}:${transfer.idempotency_key}`);
    } catch (err) {
      // Provider definitively refused creating this payout: mark failed so the reserved funds are refunded atomically.
      if (err instanceof PaymentError && isTerminalPayoutRefusal(err.providerCode, err.providerStatus, !!transfer.external_id)) {
        const { error: failed } = await admin.rpc("boundlesspay_finish_withdrawal", { _transfer_id: transfer.id, _status: "failed", _external_id: null });
        if (failed) throw failed;
        return json({ status: "failed", transfer_id: transfer.id, message: "BoundlessPay refused this payout (recipient identity verification required). The withdrawal was rejected and the funds returned to the user's balance." });
      }
      throw err;
    }
    verifyEnvironment(result, c.environment);
    if (typeof result.id !== "string" || decimalAmount(result.amount) !== Number(transfer.payout_amount) || result.currency !== (transfer.kind === "fiat" ? "NGN" : "USDT")) throw new PaymentError("Payment verification mismatch", 409);
    const expected = transfer.request_payload;
    if (isTag ? String(result.tag ?? result.destination?.tag ?? expected.tag).toLowerCase().replace(/^@/, "") !== String(expected.tag).toLowerCase().replace(/^@/, "") : transfer.kind === "fiat" ? result.destination?.account_number !== expected.account_number || result.destination?.bank_code !== expected.bank_code : result.destination?.address?.toLowerCase() !== expected.address?.toLowerCase() || result.destination?.network !== "BSC") throw new PaymentError("Payment destination mismatch", 409);
    const status = payoutState(result.status);
    const { error: saved } = await admin.rpc("boundlesspay_finish_withdrawal", { _transfer_id: transfer.id, _status: status, _external_id: result.id });
    if (saved) throw saved;
    return json({ status, transfer_id: transfer.id });
  } catch (error) { return paymentError(error); }
});