import { z } from "npm:zod@3";
import { authenticate, boundlesspay, config, corsHeaders, json, paymentError, PaymentError } from "../_shared/boundlesspay.ts";
import { requestWebhookTest, webhookTestEndpointId } from "../_shared/boundlesspayWebhookTest.ts";

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { admin } = await authenticate(req, true);
    const input = z.object({}).strict().safeParse(await req.json());
    if (!input.success) throw new PaymentError("No custom endpoint or payment inputs are accepted", 400);
    const settings = await config(admin);
    const result = await requestWebhookTest(settings.environment,
      () => boundlesspay(`/webhook-endpoints/${webhookTestEndpointId}`, settings.environment),
      () => boundlesspay(`/webhook-endpoints/${webhookTestEndpointId}/test`, settings.environment, {}, `opoll:webhook-test:${crypto.randomUUID()}`),
    ).catch(error => {
      if (error instanceof PaymentError) throw error;
      throw new PaymentError(error instanceof Error ? error.message : "Webhook test failed", 409);
    });
    // Request acceptance is not verification. Only the signed receiver records that evidence.
    return json(result);
  } catch (error) { return paymentError(error); }
});