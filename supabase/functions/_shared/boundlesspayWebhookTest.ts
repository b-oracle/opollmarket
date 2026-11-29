export const webhookTestEndpointId = "whe_71c26dd6c0674f90cd762b9b";
export const webhookTestUrl = "https://webhook.opollmarket.com";

export async function requestWebhookTest(
  environment: string,
  loadEndpoint: () => Promise<{ id?: unknown; url?: unknown; environment?: unknown; status?: unknown }>,
  send: () => Promise<{ event_id?: unknown; outcome?: unknown; delivery?: { status?: unknown; response_code?: unknown; last_error?: unknown } }>,
) {
  const endpoint = await loadEndpoint();
  if (endpoint.id !== webhookTestEndpointId || endpoint.environment !== environment) throw new Error("The webhook endpoint does not match the selected payment environment.");
  if (typeof endpoint.url !== "string" || ![webhookTestUrl, `${webhookTestUrl}/`].includes(endpoint.url)) throw new Error("The webhook endpoint must point to webhook.opollmarket.com.");
  if (endpoint.status !== "active") throw new Error("Activate the webhook endpoint in BoundlessPay before sending a test ping.");
  const result = await send();
  const delivery = result.delivery;
  const status = delivery?.status === "dead" ? "failed" : result.outcome === "delivered" && delivery?.status === "delivered" ? "delivered" : "pending";
  const eventId = typeof result.event_id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(result.event_id) ? result.event_id : null;
  const responseCode = typeof delivery?.response_code === "number" && Number.isInteger(delivery.response_code) && delivery.response_code >= 100 && delivery.response_code <= 599 ? delivery.response_code : null;
  const subscriptionBlocked = delivery?.last_error === "Endpoint disabled or not subscribed to this event.";
  return {
    status, eventId, responseCode,
    message: status === "failed"
      ? subscriptionBlocked ? "BoundlessPay blocked the ping before delivery. Ask its team to enable test pings for this active endpoint regardless of event subscriptions." : "BoundlessPay could not deliver the ping. Review the delivery in its dashboard."
      : status === "delivered" ? "BoundlessPay reports delivery. Signed webhook verification is shown separately below." : "Ping requested; awaiting signed delivery. Refresh the delivery status shortly.",
  };
}