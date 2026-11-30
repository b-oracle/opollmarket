import { adminClient, boundlesspay, config, PaymentError, verifyEnvironment } from "./boundlesspay.ts";
import { cryptoDepositAmount, decimalAmount, depositRequiresStaffReview } from "./boundlesspayPolicy.ts";
import { isApprovedLegacyCheckout } from "./legacyCheckoutException.ts";

export async function processDepositEvent(admin: ReturnType<typeof adminClient>, eventId: string) {
  const c = await config(admin);
  const event = await boundlesspay(`/webhook-events/${encodeURIComponent(eventId)}`, c.environment);
  if (event.id !== eventId || event.environment !== (c.environment === "live" ? "live" : "test")) {
    // Some responses name the test environment sandbox; both refer to non-live objects.
    if (!(event.id === eventId && c.environment === "sandbox" && event.environment === "sandbox")) throw new PaymentError("Payment environment mismatch", 409);
  }
  if (!["deposit.settled", "crypto_deposit.settled"].includes(event.type)) return { ignored: true };
  if (!event.resource_id || typeof event.data !== "object") throw new PaymentError("Missing settled deposit evidence", 502);
  let amount: number;
  let original: number;
  let currency: string;
  let rate: number;
  let userId: string;
  let resource: string;
  if (event.type === "crypto_deposit.settled") {
    const deposit = await boundlesspay(`/crypto/deposits/${encodeURIComponent(event.resource_id)}`, c.environment);
    verifyEnvironment(deposit, c.environment);
    amount = cryptoDepositAmount(deposit);
    if (typeof deposit.customer_id !== "string" || typeof deposit.id !== "string") throw new PaymentError("Missing customer deposit identity", 502);
    const { data: account, error } = await admin.from("boundlesspay_accounts").select("user_id,external_id,details").eq("environment", c.environment).eq("kind", "crypto_address").eq("customer_id", deposit.customer_id).single();
    if (error || !account || account.details.address?.toLowerCase() !== deposit.address?.toLowerCase()) throw new PaymentError("Deposit receiving address does not match its customer", 409);
    userId = account.user_id;
    resource = `crypto:${deposit.id}`;
    original = amount;
    currency = "USDT";
    rate = decimalAmount(deposit.settlement.rate);
  } else {
    const evidence = event.data;
    // Naira deposits must be found in the issued account's provider-owned transaction list.
    if (typeof evidence.virtual_account_id !== "string" || typeof evidence.id !== "string") throw new PaymentError("Naira deposit account evidence missing", 502);
    const { data: account, error } = await admin.from("boundlesspay_accounts").select("user_id,external_id").eq("environment", c.environment).eq("kind", "naira_va").eq("external_id", evidence.virtual_account_id).single();
    if (error || !account) throw new PaymentError("Naira receiving account not recognised", 409);
    let cursor: string | null = null;
    let verified: Record<string, any> | undefined;
    for (let page = 0; page < 20; page++) {
      const list = await boundlesspay(`/virtual-accounts/${encodeURIComponent(account.external_id)}/transactions?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, c.environment);
      verified = list.data?.find((item: Record<string, any>) => item.id === evidence.id);
      if (verified || !list.has_more || !list.next_cursor) break;
      cursor = list.next_cursor;
    }
    if (!verified || verified.currency !== "NGN" || verified.status !== "settled") throw new PaymentError("Naira deposit has not settled", 409);
    original = decimalAmount(verified.amount);
    const quote = await boundlesspay("/rates/USD-NGN", c.environment);
    if (quote.base_currency !== "USD" || quote.quote_currency !== "NGN") throw new PaymentError("Naira conversion rate unavailable", 503);
    const { data: settings, error: settingsError } = await admin.from("commission_settings").select("naira_rate_markup").limit(1).single();
    if (settingsError) throw settingsError;
    rate = decimalAmount(quote.rate) * (1 + Number(settings?.naira_rate_markup ?? 0) / 100);
    // Freeze the verified quote on the first successful credit; retries use the recorded amount.
    resource = `fiat:${verified.id}`;
    const { data: previous, error: previousError } = await admin.from("boundlesspay_events").select("amount_usd,exchange_rate").eq("environment", c.environment).eq("resource_id", resource).maybeSingle();
    if (previousError) throw previousError;
    amount = previous ? Number(previous.amount_usd) : Math.floor(original / rate * 100) / 100;
    if (previous) rate = Number(previous.exchange_rate);
    currency = "NGN";
    userId = account.user_id;
  }
  return await checkAndCredit(admin, c.environment, event.id, event.type, resource, userId, amount, original, currency, rate);
}

async function checkAndCredit(admin: ReturnType<typeof adminClient>, environment: string, eventId: string, eventType: string, resource: string, userId: string, amount: number, original: number, currency: string, rate: number, skipMin = false) {
  const { data: settings, error: limitsError } = await admin.from("commission_settings").select("deposit_min_amount,deposit_max_amount,kyc_tier1_daily_limit,kyc_tier2_daily_limit").limit(1).single();
  const { data: profile, error: profileError } = await admin.from("profiles").select("kyc_status,is_blocked").eq("id", userId).single();
  if (limitsError || profileError || !settings || !profile) throw new PaymentError("Deposit checks unavailable", 503);
  const approvedLegacyCheckout = isApprovedLegacyCheckout(environment, resource, userId, original, currency);
  if (depositRequiresStaffReview(profile, settings, amount, skipMin, original, currency, approvedLegacyCheckout)) throw new PaymentError("Deposit requires staff review; funds have not been credited", 409);
  const { data: rows, error: totalError } = await admin.from("boundlesspay_events").select("amount_usd,resource_id").eq("user_id", userId).eq("environment", environment).gte("created_at", new Date(Date.now() - 86400000).toISOString());
  if (totalError) throw totalError;
  const total = (rows ?? []).filter(row => row.resource_id !== resource).reduce((sum, row) => sum + Number(row.amount_usd), 0);
  if (total + amount > Number(profile.kyc_status === "tier2" ? settings.kyc_tier2_daily_limit : settings.kyc_tier1_daily_limit)) throw new PaymentError("Deposit daily limit requires staff review", 409);
  const { data: id, error } = await admin.rpc("boundlesspay_credit_deposit", { _environment: environment, _event_id: eventId, _resource_id: resource, _event_type: eventType, _user_id: userId, _amount_usd: amount, _amount_original: original, _currency: currency, _exchange_rate: rate });
  if (error) throw error;
  return { credited: true, id, environment: environment };
}

// Checkout sessions: re-fetch the session from BoundlessPay and match it to the one we issued before crediting.
// A fully paid session reports "0"/"0.00" outstanding; decimalAmount rejects zero, so parse non-negative here.
export function outstandingAmount(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^\d+(\.\d{1,18})?$/.test(text)) throw new PaymentError("Invalid outstanding amount", 502);
  return Number(text);
}

export async function processCheckoutEvent(admin: ReturnType<typeof adminClient>, event: Record<string, any>, staffReviewed = false) {
  const c = await config(admin);
  if (typeof event.resource_id !== "string") throw new PaymentError("Missing checkout evidence", 502);
  const session = await boundlesspay(`/checkout-sessions/${encodeURIComponent(event.resource_id)}`, c.environment);
  const { data: row, error } = await admin.from("boundlesspay_checkouts").select("*").eq("environment", c.environment).eq("session_id", event.resource_id).single();
  if (error || !row) throw new PaymentError("Checkout not recognised", 409);
  if (session.id !== row.session_id || session.reference !== row.reference || session.method !== row.method) throw new PaymentError("Checkout identity mismatch", 409);
  if (session.status !== "paid" || outstandingAmount(session.amount_outstanding) > 0) throw new PaymentError("Checkout has not been fully paid", 409);
  let amount: number, original: number, rate: number, currency: string;
  const resource = `checkout:${row.session_id}`;
  if (row.method === "crypto") {
    // Credit the requested amount; the BoundlessPay fee is paid on top by the customer.
    amount = Number(row.amount); original = amount; rate = 1; currency = "USDT";
  } else {
    original = Number(row.amount);
    const { data: previous } = await admin.from("boundlesspay_events").select("amount_usd,exchange_rate").eq("environment", c.environment).eq("resource_id", resource).maybeSingle();
    if (previous) { amount = Number(previous.amount_usd); rate = Number(previous.exchange_rate); }
    else {
      const quote = await boundlesspay("/rates/USD-NGN", c.environment);
      if (quote.base_currency !== "USD" || quote.quote_currency !== "NGN") throw new PaymentError("Naira conversion rate unavailable", 503);
      const { data: st, error: se } = await admin.from("commission_settings").select("naira_rate_markup").limit(1).single();
      if (se) throw se;
      rate = decimalAmount(quote.rate) * (1 + Number(st?.naira_rate_markup ?? 0) / 100);
      amount = Math.floor(original / rate * 100) / 100;
    }
    currency = "NGN";
  }
  const result = await checkAndCredit(admin, c.environment, event.id, event.type, resource, row.user_id, amount, original, currency, rate, staffReviewed);
  await admin.from("boundlesspay_checkouts").update({ status: "paid", updated_at: new Date().toISOString() }).eq("id", row.id);
  return result;
}
