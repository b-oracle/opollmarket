const APP_ORIGINS = new Set([
  "https://opoll.org", "https://www.opoll.org",
  "https://opollmarket.com", "https://www.opollmarket.com",
  "https://opollmarket.lovable.app",
  "https://id-preview--fbc135e2-c42c-4d3f-bb3e-e7385ced809f.lovable.app",
]);

export function safeTwitterRedirect(value: unknown): string {
  try {
    const url = new URL(typeof value === "string" ? value : "https://opoll.org/profile");
    if (APP_ORIGINS.has(url.origin) && !url.username && !url.password) return url.href;
  } catch { /* Invalid destinations return to the profile. */ }
  return "https://opoll.org/profile";
}

/** A quoted filter value cannot introduce additional filter expressions. */
export function marketSearchPattern(value: string): string {
  const literal = value.trim().slice(0, 200).replace(/[%_]/g, "");
  return `"%${literal.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}%"`;
}

export function privateSpaceAdmission(isPrivate: boolean, privileged: boolean, invited: boolean): boolean {
  return !isPrivate || privileged || invited;
}

export function broadcastDestinationMatches(record: { market_id?: string; space_id?: string } | null, field: "market_id" | "space_id", destination: unknown): boolean {
  return !!record && typeof destination === "string" && record[field] === destination;
}

export const supportedCrypto = new Set(["BTC", "ETH", "BNB", "SOL", "XRP", "ADA", "DOGE", "MATIC", "AVAX", "DOT", "LINK", "SHIB", "LTC", "TRX", "TON", "PEPE"]);
export const supportedForex = new Set(["EUR/USD", "GBP/USD", "USD/JPY", "AUD/USD", "USD/CAD", "USD/CHF", "NZD/USD", "EUR/GBP"]);

/**
 * Only listed symbols may reach a paid price provider.
 * A forex-shaped symbol (or type "forex") must be in the forex list; a type "crypto"
 * symbol must be in the crypto list. Anything else (commodities, indices) passes through.
 */
export function priceAssetIsSupported(body: { type?: unknown; asset?: unknown }): boolean {
  if (typeof body.asset !== "string" || !body.asset) return false;
  const normalized = body.asset.toUpperCase();
  if (body.type === "forex" || normalized.includes("/")) return supportedForex.has(normalized);
  return body.type !== "crypto" || supportedCrypto.has(normalized);
}