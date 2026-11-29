import { describe, expect, it, vi } from "vitest";
import { verifyConnection } from "../../supabase/functions/_shared/boundlesspayVerification";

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