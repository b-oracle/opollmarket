type Config = {
  environment: string;
  connection_verified: boolean;
  webhook_verified: boolean;
  sandbox_verified: boolean;
  crypto_withdrawal: boolean;
  fiat_withdrawal: boolean;
};

// Fallback is an explicit saved provider choice, not a response to an API error.
export function withdrawalProvider(config: Config | undefined, kind: "crypto" | "fiat", staff: boolean, unavailable = false, boundlessPayAttempted = false): "boundlesspay" | "legacy" | "unavailable" {
  if (unavailable || !config) return "unavailable";
  const enabled = kind === "crypto" ? config.crypto_withdrawal : config.fiat_withdrawal;
  const selected = enabled && (config.environment !== "sandbox" || staff);
  if (!selected) return boundlessPayAttempted ? "unavailable" : "legacy";
  if (config.environment === "live" && config.connection_verified && config.webhook_verified && config.sandbox_verified) return "boundlesspay";
  if (config.environment === "sandbox" && staff) return "boundlesspay";
  return "unavailable";
}