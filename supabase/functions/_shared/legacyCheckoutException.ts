// Owner-authorized exception for one paid checkout issued before the currency floors.
// This is not a general staff waiver. The original checkout resource remains the dedupe key.
export function isApprovedLegacyCheckout(environment: string, resource: string, userId: string, original: number, currency: string): boolean {
  return environment === "live"
    && resource === "checkout:chk_c5f9b35a359743e613754659"
    && userId === "5ce4daab-7026-4059-87e5-aef29fd7e8a4"
    && original === 1000
    && currency === "NGN";
}