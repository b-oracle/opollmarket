/** Saved market/transaction ownership, not an event's claimed user, authorizes delivery. */
export async function partnerMayReceiveEvent(admin: any, keyId: string, eventType: string, payload: unknown): Promise<boolean> {
  if (!payload || typeof payload !== "object") return false;
  const envelope = payload as Record<string, any>;
  const data = envelope.data && typeof envelope.data === "object" ? envelope.data : {};
  if (eventType.startsWith("market.")) {
    const marketId = envelope.market_id ?? data.market_id;
    if (typeof marketId !== "string" || !marketId) return false;
    const { data: market, error } = await admin.from("markets").select("api_key_id").eq("id", marketId).maybeSingle();
    return !error && market?.api_key_id === keyId;
  }
  if (eventType.startsWith("deposit.")) {
    if (typeof data.payment_id !== "string" || !data.payment_id) return false;
    const { data: transaction, error } = await admin.from("transactions").select("id")
      .eq("nowpayments_payment_id", data.payment_id).eq("api_key_id", keyId).eq("type", "deposit").maybeSingle();
    return !error && !!transaction;
  }
  // Unknown or unscoped events must never be broadcast to all partners.
  return false;
}