import { expect, it } from "vitest";
import { blockedEmailDomains } from "../lib/blockedEmailDomains";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

it("enforces the exact domain denylist on the server", async () => {
  for (const domain of new Set(blockedEmailDomains)) {
    const response = await fetch(`${url}/rest/v1/rpc/email_domain_is_blocked`, { method: "POST", headers, body: JSON.stringify({ _email: `USER@SUB.${domain.toUpperCase()}` }) });
    expect(response.ok).toBe(true);
    expect(await response.json()).toBe(true);
  }
}, 30000);

it("keeps Gmail allowed by the server domain policy", async () => {
  const response = await fetch(`${url}/rest/v1/rpc/email_domain_is_blocked`, { method: "POST", headers, body: JSON.stringify({ _email: "USER@GMAIL.COM" }) });
  expect(response.ok).toBe(true);
  expect(await response.json()).toBe(false);
});

for (const name of ["_cron_edge_headers", "claim_market_for_resolution", "cancel_market_atomic", "adjust_balance", "adjust_platform_pool"]) it(`denies public execution of ${name}`, async () => {
  const payload: Record<string, unknown> = name === "adjust_balance" ? { _user_id: "00000000-0000-0000-0000-000000000000", _delta: 0, _bonus_delta: 0, _insurance_delta: 0 } : name === "adjust_platform_pool" ? { _delta: 0 } : name === "_cron_edge_headers" ? {} : { _market_id: "00000000-0000-0000-0000-000000000000" };
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(payload) });
  expect([401, 403, 404]).toContain(response.status);
});

it("denies unauthenticated access to payout verification", async () => {
  const response = await fetch(`${url}/functions/v1/verify-np-payout`, { method: "POST", headers, body: JSON.stringify({ batch_id: "1", action: "status" }) });
  expect(response.status).toBe(401);
});