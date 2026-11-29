import { describe, expect, it, vi } from "vitest";
import { clientIpFrom, isAllowedSignupCountry, lookupCountry } from "../../supabase/functions/_shared/signupRegion";
import { isBlockedEmailDomain } from "@/lib/blockedEmailDomains";

describe("Nigeria-only sign-up", () => {
  it("allows Nigeria and refuses other or unknown countries", () => {
    expect(isAllowedSignupCountry("NG")).toBe(true);
    expect(isAllowedSignupCountry("ng")).toBe(true);
    expect(isAllowedSignupCountry("NL")).toBe(false);
    expect(isAllowedSignupCountry("US")).toBe(false);
    expect(isAllowedSignupCountry(null)).toBe(false);
  });

  it("reads the first client address", () => {
    expect(clientIpFrom(new Headers({ "x-forwarded-for": "102.89.1.2, 10.0.0.1" }))).toBe("102.89.1.2");
    expect(clientIpFrom(new Headers())).toBeNull();
  });

  it("fails closed when no location service answers", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("down"));
    expect(await lookupCountry("102.89.1.2", fetchImpl)).toBeNull();
  });

  it("falls back to the next location service", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, country_code: "NG" })));
    expect(await lookupCountry("102.89.1.2", fetchImpl)).toBe("NG");
  });
});

describe("attacker email domains", () => {
  it("blocks the throwaway services used in the attack but keeps Gmail and Yahoo", () => {
    for (const e of ["a@tutanota.com", "a@1secmail.net", "a@guerrillamail.org", "a@mailinator.com", "a@yopmail.fr", "a@protonmail.com", "a@mail.tm", "a@opoll.org"]) {
      expect(isBlockedEmailDomain(e)).toBe(true);
    }
    expect(isBlockedEmailDomain("a@gmail.com")).toBe(false);
    expect(isBlockedEmailDomain("a@yahoo.com")).toBe(false);
  });
});
