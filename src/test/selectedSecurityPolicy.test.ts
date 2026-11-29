import { describe, expect, it } from "vitest";
import { csvCell, spreadsheetText } from "../lib/spreadsheetSafety";
import { safeTwitterRedirect, marketSearchPattern, privateSpaceAdmission, broadcastDestinationMatches, supportedCrypto, supportedForex } from "../../supabase/functions/_shared/selectedSecurityPolicy";
import { CRYPTO_ASSETS, FOREX_ASSETS } from "../data/assetClasses";

describe("selected security controls", () => {
  it.each(["=SUM(1,2)", "+cmd", "-cmd", "@cmd", " \t=cmd", "\n=cmd"])("neutralizes formula %s", value => {
    expect(spreadsheetText(value)).toBe(`'${value}`);
    expect(csvCell(value).startsWith('"\'')).toBe(true);
  });
  it("preserves plain text and quotes CSV delimiters", () => {
    expect(csvCell('A,"B"')).toBe('"A,""B"""');
    expect(spreadsheetText("World Cup")).toBe("World Cup");
  });
  it.each(["https://evil.test/profile", "https://opoll.org.evil.test", "javascript:alert(1)", "https://evil@opoll.org/profile"])("rejects foreign redirect %s", value => expect(safeTwitterRedirect(value)).toBe("https://opoll.org/profile"));
  it("preserves app profile destinations", () => expect(safeTwitterRedirect("https://www.opoll.org/profile?tab=settings")).toBe("https://www.opoll.org/profile?tab=settings"));
  it("contains injected search syntax inside an escaped literal", () => {
    expect(marketSearchPattern('cup,status.eq.resolved')).toBe('"%cup,status.eq.resolved%"');
    expect(marketSearchPattern('cup"),status.eq.resolved')).toBe('"%cup\\"),status.eq.resolved%"');
  });
  it("requires invitations for private non-host admission", () => {
    expect(privateSpaceAdmission(true, false, false)).toBe(false);
    expect(privateSpaceAdmission(true, false, true)).toBe(true);
    expect(privateSpaceAdmission(true, true, false)).toBe(true);
    expect(privateSpaceAdmission(false, false, false)).toBe(true);
  });
  it.each(["market_id", "space_id"] as const)("binds broadcast %s to its saved destination", field => {
    expect(broadcastDestinationMatches({ [field]: "saved-destination" }, field, "other-destination")).toBe(false);
    expect(broadcastDestinationMatches({ [field]: "saved-destination" }, field, "saved-destination")).toBe(true);
    expect(broadcastDestinationMatches(null, field, "saved-destination")).toBe(false);
  });
  it("preserves every configured crypto asset and rejects arbitrary tickers", () => {
    expect(CRYPTO_ASSETS.every(asset => supportedCrypto.has(asset.symbol))).toBe(true);
    expect(supportedCrypto.has("INJECTED/USD?apikey=x")).toBe(false);
  });
  it("preserves every configured forex pair and rejects arbitrary pairs", () => {
    expect(FOREX_ASSETS.every(asset => supportedForex.has(asset.symbol))).toBe(true);
    expect(supportedForex.has("AAA/BBB")).toBe(false);
  });
});