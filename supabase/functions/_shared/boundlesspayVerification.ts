// A connection probe proves only connectivity, never webhook delivery or money flows.
export function confirmedWebhookEnvironment(event: { id?: unknown; environment?: unknown }, eventId: string, selectedEnvironment: string) {
  if (event.id !== eventId) throw new Error("Payment event identity mismatch");
  const environment = event.environment === "test" || event.environment === "sandbox" ? "sandbox" : event.environment === "live" ? "live" : null;
  if (!environment || environment !== selectedEnvironment) throw new Error("Payment environment mismatch");
  return environment;
}

export async function verifyConnection(
  environment: string,
  probe: () => Promise<unknown>,
  record: (environment: string) => Promise<void>,
) {
  await probe();
  await record(environment);
  return { connected: true, environment };
}