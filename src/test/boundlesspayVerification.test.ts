import { describe, expect, it, vi } from "vitest";
import { confirmedWebhookEnvironment, verifyConnection } from "../../supabase/functions/_shared/boundlesspayVerification";

describe("BoundlessPay webhook verification", () => {
  it("accepts a provider-confirmed live event for the live environment", () => {
    expect(confirmedWebhookEnvironment({ id: "evt_1", environment: "live" }, "evt_1", "live")).toBe("live");
  });
  it("does not allow a test delivery to verify live setup", () => {
    expect(() => confirmedWebhookEnvironment({ id: "evt_1", environment: "test" }, "evt_1", "live")).toThrow("Payment environment mismatch");
  });
  it("requires the provider to confirm the exact delivered event ID", () => {
    expect(() => confirmedWebhookEnvironment({ id: "evt_other", environment: "live" }, "evt_1", "live")).toThrow("Payment event identity mismatch");
  });
  it("does not verify an event without environment evidence", () => {
    expect(() => confirmedWebhookEnvironment({ id: "evt_1" }, "evt_1", "live")).toThrow("Payment environment mismatch");
  });
  it("normalizes provider test events to the sandbox environment", () => {
    expect(confirmedWebhookEnvironment({ id: "evt_1", environment: "test" }, "evt_1", "sandbox")).toBe("sandbox");
  });
});

describe("BoundlessPay connection verification", () => {
  it("records only the environment that passed its connection check", async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    expect(await verifyConnection("live", async () => ({}), record)).toEqual({ connected: true, environment: "live" });
    expect(record).toHaveBeenCalledExactlyOnceWith("live");
  });
  it("does not record verification when credentials fail", async () => {
    const record = vi.fn();
    await expect(verifyConnection("live", async () => { throw new Error("Rejected"); }, record)).rejects.toThrow("Rejected");
    expect(record).not.toHaveBeenCalled();
  });
  it("does not report success when verification could not be saved", async () => {
    await expect(verifyConnection("sandbox", async () => ({}), async () => { throw new Error("Save failed"); })).rejects.toThrow("Save failed");
  });
});