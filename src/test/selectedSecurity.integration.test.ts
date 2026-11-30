import { expect, it } from "vitest";
import { supabase as client } from "../integrations/supabase/client";
import { marketSearchPattern, priceAssetIsSupported } from "../../supabase/functions/_shared/selectedSecurityPolicy";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const noId = "00000000-0000-0000-0000-000000000000";
const publicHeaders = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

for (const endpoint of ["check-sports-scores", "process-notification-emails", "import-polymarkets", "verify-bank-account", "delete-space-recording", "log-kyc-device"]) {
  it(`denies unsigned ${endpoint} requests`, async () => {
    const response = await fetch(`${url}/functions/v1/${endpoint}`, { method: "POST", headers: publicHeaders, body: JSON.stringify({ space_id: noId, kyc_submission_id: noId }) });
    expect(response.status).toBe(401);
  });
}

it.each([{ type: "crypto", asset: "ARBITRARY_TICKER" }, { type: "forex", asset: "AAA/BBB" }])("rejects unsupported provider symbols: $asset", body => {
  expect(priceAssetIsSupported(body)).toBe(false);
});

it("accepts only listed symbols and passes commodities through", () => {
  expect(priceAssetIsSupported({ type: "crypto", asset: "btc" })).toBe(true);
  expect(priceAssetIsSupported({ type: "forex", asset: "EUR/USD" })).toBe(true);
  expect(priceAssetIsSupported({ type: "commodity", asset: "GOLD" })).toBe(true);
  expect(priceAssetIsSupported({ type: "forex", asset: "BTC/USD" })).toBe(false);
  expect(priceAssetIsSupported({ type: "crypto", asset: "" })).toBe(false);
});

it("refuses unsigned price lookups", async () => {
  const response = await fetch(`${url}/functions/v1/commodity-price`, { method: "POST", headers: publicHeaders, body: JSON.stringify({ type: "crypto", asset: "BTC" }) });
  expect(response.status).toBe(401);
});

it("denies public liquidity debit and withdrawal claiming", async () => {
  for (const [name, body] of [["add_market_liquidity", { _user_id: noId, _market_id: noId, _amount: 1 }], ["claim_withdrawal_for_processing", { _withdrawal_id: noId, _action: "approve" }]] as const) {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers: publicHeaders, body: JSON.stringify(body) });
    expect([401, 403, 404]).toContain(response.status);
  }
});

it.each(['nonexistent-security-query,status.eq.active', 'nonexistent-security-query"),status.eq.active'])("search filters treat injected expressions as literal text: %s", async query => {
  const pattern = marketSearchPattern(query);
  const params = new URLSearchParams({ select: "id", status: "eq.active", or: `(title.ilike.${pattern},description.ilike.${pattern})`, limit: "5" });
  const response = await fetch(`${url}/rest/v1/markets?${params}`, { headers: publicHeaders });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
});

it.skipIf(!process.env.SECURITY_TEST_ACCESS_TOKEN)("ordinary signed-in users cannot start scheduled writers", async () => {
  const token = process.env.SECURITY_TEST_ACCESS_TOKEN;
  if (!token) throw new Error("Signed-in test session required");
  for (const name of ["check-sports-scores", "process-notification-emails", "import-polymarkets"]) {
    const response = await fetch(`${url}/functions/v1/${name}`, { method: "POST", headers: { ...publicHeaders, Authorization: `Bearer ${token}` }, body: "{}" });
    expect(response.status).toBe(401);
  }
});

it.skipIf(!process.env.SECURITY_TEST_ACCESS_TOKEN)("signed-in device logging requires an owned identity submission", async () => {
  const token = process.env.SECURITY_TEST_ACCESS_TOKEN;
  if (!token) throw new Error("Signed-in test session required");
  const response = await fetch(`${url}/functions/v1/log-kyc-device`, { method: "POST", headers: { ...publicHeaders, Authorization: `Bearer ${token}` }, body: JSON.stringify({ kyc_submission_id: noId }) });
  expect(response.status).toBe(403);
});

// A staff-created private fixture is supplied when the test account is unverified.
it.skipIf(!process.env.SECURITY_TEST_ACCESS_TOKEN || !process.env.SECURITY_TEST_SPACE_ID)("deleting a host recording revokes an already-issued link", async () => {
  const token = process.env.SECURITY_TEST_ACCESS_TOKEN;
  if (!token) throw new Error("Signed-in test session required");
  const { data: auth, error: authError } = await client.auth.getUser(token);
  expect(authError).toBeNull();
  if (!auth.user) throw new Error("Signed-in user required");
  const headers = { ...publicHeaders, Authorization: `Bearer ${token}` };
  const id = process.env.SECURITY_TEST_SPACE_ID;
  if (!id) throw new Error("Temporary recording fixture required");
  const path = `${auth.user.id}/security-check-${id}.webm`;
  const storagePath = `${url}/storage/v1/object/space-recordings/${path}`;
  try {
    const uploaded = await fetch(storagePath, { method: "POST", headers: { ...headers, "Content-Type": "audio/webm" }, body: new Uint8Array([1, 2, 3, 4]) });
    expect(uploaded.ok).toBe(true);
    const attached = await fetch(`${url}/rest/v1/spaces?id=eq.${id}`, { method: "PATCH", headers, body: JSON.stringify({ is_recorded: true, recording_url: path }) });
    expect(attached.ok).toBe(true);
    const signed = await fetch(`${url}/storage/v1/object/sign/space-recordings/${path}`, { method: "POST", headers, body: JSON.stringify({ expiresIn: 900 }) });
    expect(signed.ok).toBe(true);
    const { signedURL } = await signed.json();
    const playback = `${url}/storage/v1${signedURL}`;
    expect((await fetch(playback)).ok).toBe(true);
    const deleted = await fetch(`${url}/functions/v1/delete-space-recording`, { method: "POST", headers, body: JSON.stringify({ space_id: id }) });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ success: true });
    expect((await fetch(playback)).ok).toBe(false);
    const readback = await fetch(`${url}/rest/v1/spaces?id=eq.${id}&select=recording_url,is_recorded`, { headers });
    expect(await readback.json()).toEqual([{ recording_url: null, is_recorded: false }]);
  } finally {
    await fetch(storagePath, { method: "DELETE", headers });
    await fetch(`${url}/rest/v1/spaces?id=eq.${id}`, { method: "DELETE", headers });
  }
}, 30000);