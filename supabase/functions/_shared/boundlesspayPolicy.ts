import { meetsDepositMinimum } from "./depositMinimums.ts";
export type PaymentEnvironment = "sandbox" | "live";

export function paymentEnvironment(livemode: unknown): PaymentEnvironment {
  if (typeof livemode !== "boolean") throw new Error("Missing payment environment");
  return livemode ? "live" : "sandbox";
}

export function decimalAmount(value: unknown): number {
  if (typeof value !== "string" || !/^\d+(\.\d{1,18})?$/.test(value)) throw new Error("Invalid payment amount");
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) throw new Error("Invalid payment amount");
  return amount;
}

export function withdrawalAmounts(amount: number, feePercent: number, rate = 1) {
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(feePercent) || feePercent < 0 || feePercent >= 100 || !Number.isFinite(rate) || rate <= 0) throw new Error("Invalid withdrawal quote");
  const fee = Math.round(amount * feePercent) / 100;
  const net = Math.round((amount - fee) * 100) / 100;
  return { fee, net, payout: Math.floor(net * rate * 100) / 100 };
}

export function payoutState(status: unknown): "completed" | "failed" | "processing" {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "rejected" || status === "cancelled") return "failed";
  return "processing";
}

export function cryptoDepositAmount(deposit: Record<string, any>) {
  if (deposit.asset !== "USDT" || deposit.network !== "BSC" || deposit.status !== "confirmed" || deposit.settlement?.status !== "settled") throw new Error("Crypto deposit is not settled USDT on BSC");
  // BoundlessPay customer payment codes settle into NGN: don't credit on detection alone.
  return decimalAmount(deposit.amount);
}

// Deposit eligibility rule shared by the automatic webhook path and the staff re-check path.
// Staff review alone cannot waive currency minimums; only the exact owner-approved legacy checkout can.
export function depositRequiresStaffReview(
  profile: { kyc_status: string; is_blocked: boolean },
  settings: { deposit_min_amount?: number | string; deposit_max_amount?: number | string },
  amount: number,
  _staffReviewed = false,
  original = amount,
  currency = "USD",
  approvedLegacyCheckout = false,
): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return true;
  if (profile.is_blocked || !["tier1", "tier2"].includes(profile.kyc_status)) return true;
  if (!meetsDepositMinimum(original, currency) && !approvedLegacyCheckout) return true;
  return amount > Number(settings.deposit_max_amount ?? 50000);
}

export async function verifyBoundlessPaySignature(raw: string, header: string | null, secret: string, nowSeconds = Date.now() / 1000): Promise<boolean> {
  if (!header || !secret) return false;
  const fields = Object.fromEntries(header.split(",").map(part => part.trim().split("=")));
  if (!/^\d+$/.test(fields.t ?? "") || !/^[a-fA-F0-9]{64}$/.test(fields.v1 ?? "") || Math.abs(nowSeconds - Number(fields.t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${fields.t}.${raw}`)));
  const signature = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  let difference = 0;
  for (let i = 0; i < signature.length; i++) difference |= signature.charCodeAt(i) ^ fields.v1.toLowerCase().charCodeAt(i);
  return difference === 0;
}
// A provider refusal of a new payout is terminal only for codes proving nothing was created; timeouts and 5xx stay unknown.
const TERMINAL_PAYOUT_REFUSALS = new Set(["COMPLIANCE_BLOCKED"]);
export function isTerminalPayoutRefusal(code: string | undefined, httpStatus: number | undefined, hadExternalId: boolean) {
  return !hadExternalId && !!code && TERMINAL_PAYOUT_REFUSALS.has(code) && !!httpStatus && httpStatus >= 400 && httpStatus < 500;
}
