import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth,
    from: () => ({ select: async () => ({ data: [] }) }),
    channel: () => ({ on: () => ({ subscribe: vi.fn() }) }),
  },
}));

describe("protected price fallback", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_SUPABASE_PROJECT_ID", "test-project");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "public-key");
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("does not call the protected endpoint for signed-out crypto, metals or forex", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ price: "50000" }) });
    vi.stubGlobal("fetch", request);
    const { fetchAssetPrice } = await import("@/lib/cryptoPriceProvider");
    expect(await fetchAssetPrice("BTC")).toBe(50000);
    expect(await fetchAssetPrice("XAU")).toBeNull();
    expect(await fetchAssetPrice("EUR/USD")).toBeNull();
    expect(request).toHaveBeenCalled();
    expect(request.mock.calls.every(([url]) => !String(url).includes("/commodity-price"))).toBe(true);
  });

  it("sends the user session token for all three protected price paths", async () => {
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "test-user-token" } }, error: null });
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ price: 42 }) });
    vi.stubGlobal("fetch", request);
    const { fetchAssetPrice } = await import("@/lib/cryptoPriceProvider");
    for (const asset of ["BTC", "XAU", "EUR/USD"]) expect(await fetchAssetPrice(asset)).toBe(42);
    expect(request).toHaveBeenCalledTimes(3);
    for (const [url, options] of request.mock.calls) {
      expect(url).toContain("/commodity-price");
      expect(options.headers.Authorization).toBe("Bearer test-user-token");
    }
  });

  it("treats a rejected session as an unavailable fallback rather than throwing", async () => {
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "expired-test-token" } }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const { fetchAssetPrice } = await import("@/lib/cryptoPriceProvider");
    expect(await fetchAssetPrice("XAU")).toBeNull();
  });
});