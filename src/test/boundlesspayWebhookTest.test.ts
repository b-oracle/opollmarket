import { describe, expect, it, vi } from "vitest";
import { requestWebhookTest, webhookTestEndpointId, webhookTestUrl } from "../../supabase/functions/_shared/boundlesspayWebhookTest";

const endpoint = { id: webhookTestEndpointId, url: webhookTestUrl, environment: "live", status: "active" };
describe("BoundlessPay admin webhook test", () => {
  it("only triggers the selected live endpoint on webhook.opollmarket.com", async () => {
    const send = vi.fn().mockResolvedValue({ event_id: "evt_ping", outcome: "delivered", delivery: { status: "delivered", response_code: 200 } });
    const result = await requestWebhookTest("live", async () => ({ ...endpoint, url: `${webhookTestUrl}/` }), send);
    expect(send).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ status: "delivered", eventId: "evt_ping", responseCode: 200 });
    expect(result).not.toHaveProperty("webhook_verified");
    expect(result).not.toHaveProperty("sandbox_verified");
  });
  it("does not trigger the live endpoint while sandbox is selected", async () => {
    const send = vi.fn();
    await expect(requestWebhookTest("sandbox", async () => endpoint, send)).rejects.toThrow("environment");
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects an endpoint on another domain", async () => {
    const send = vi.fn();
    await expect(requestWebhookTest("live", async () => ({ ...endpoint, url: "https://opoll.org/functions/v1/boundlesspay-webhook" }), send)).rejects.toThrow("webhook.opollmarket.com");
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects paused endpoints", async () => {
    const send = vi.fn();
    await expect(requestWebhookTest("live", async () => ({ ...endpoint, status: "paused" }), send)).rejects.toThrow("Activate");
    expect(send).not.toHaveBeenCalled();
  });
  it("reports a dead delivery as failed even when the request is accepted as retrying", async () => {
    const result = await requestWebhookTest("live", async () => endpoint, async () => ({ outcome: "retrying", delivery: { status: "dead", last_error: "Endpoint disabled or not subscribed to this event." } }));
    expect(result.status).toBe("failed");
    expect(result.responseCode).toBeNull();
  });
  it("does not claim delivery for a queued ping", async () => {
    const result = await requestWebhookTest("live", async () => endpoint, async () => ({ outcome: "retrying", delivery: { status: "pending" } }));
    expect(result.status).toBe("pending");
  });
});