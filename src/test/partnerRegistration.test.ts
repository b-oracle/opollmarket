import { expect, it, vi } from "vitest";
import { registerPartnerAccount } from "../../supabase/functions/_shared/partnerRegistration";

it("requires email verification and never returns signup sessions or user details", async () => {
  const signUp = vi.fn().mockResolvedValue({ error: null, data: { user: { id: "existing-user" }, session: { access_token: "must-not-escape", refresh_token: "must-not-escape" } } });
  const result = await registerPartnerAccount({ signUp }, { email: " CUSTOMER@GMAIL.COM ", password: "strong-password", email_confirm: true });
  expect(result.verification_required).toBe(true);
  expect(result).not.toHaveProperty("access_token");
  expect(result).not.toHaveProperty("refresh_token");
  expect(result).not.toHaveProperty("user");
  expect(signUp).toHaveBeenCalledExactlyOnceWith({ email: "customer@gmail.com", password: "strong-password", options: { emailRedirectTo: "https://opoll.org/" } });
});

it("fails registration without disclosing provider details", async () => {
  const signUp = vi.fn().mockResolvedValue({ error: { message: "internal schema detail" } });
  await expect(registerPartnerAccount({ signUp }, { email: "user@gmail.com", password: "strong-password" })).rejects.toThrow("Unable to register.");
});

it.each([null, {}, { email: 123, password: "strong-password" }, { email: "invalid", password: "strong-password" }, { email: "user@gmail.com", password: "short" }])("rejects invalid credentials before signup: %j", async (input) => {
  const signUp = vi.fn();
  await expect(registerPartnerAccount({ signUp }, input)).rejects.toThrow();
  expect(signUp).not.toHaveBeenCalled();
});