// A connection probe proves only connectivity, never webhook delivery or money flows.
export async function verifyConnection(
  environment: string,
  probe: () => Promise<unknown>,
  record: (environment: string) => Promise<void>,
) {
  await probe();
  await record(environment);
  return { connected: true, environment };
}