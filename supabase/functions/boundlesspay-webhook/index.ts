import { z } from "npm:zod@3";
import { adminClient, boundlesspay, config, corsHeaders, json, paymentError, PaymentError } from "../_shared/boundlesspay.ts";
import { verifyBoundlessPaySignature } from "../_shared/boundlesspayPolicy.ts";
import { processCheckoutEvent, processDepositEvent } from "../_shared/boundlesspayDeposits.ts";
import { confirmedWebhookEnvironment } from "../_shared/boundlesspayVerification.ts";
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let signatureValid = false;
  let eventVerified = false;
  let environment: string | null = null;
  let eventId: string | null = null;
  let eventType: string | null = null;
  let result = "rejected";
  let message = "Notification rejected";
  let response: Response;
  try {
    const raw = await req.text();
    if (raw.length > 262144) throw new PaymentError("Notification too large", 413);
    signatureValid = await verifyBoundlessPaySignature(raw, req.headers.get("BoundlessPay-Signature"), Deno.env.get("BOUNDLESSPAY_WEBHOOK_SECRET") ?? "");
    if (!signatureValid) throw new PaymentError("Invalid payment notification signature", 401);
    const input = z.object({ id: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/) }).safeParse(JSON.parse(raw));
    if (!input.success) throw new PaymentError("Invalid payment notification");
    eventId = input.data.id;
    const admin = adminClient();
    const settings = await config(admin);
    const event = await boundlesspay(`/webhook-events/${encodeURIComponent(eventId)}`, settings.environment);
    try { environment = confirmedWebhookEnvironment(event, eventId, settings.environment); }
    catch { throw new PaymentError("Payment event identity or environment mismatch", 409); }
    eventVerified = true;
    eventType = typeof event.type === "string" && /^[a-zA-Z0-9_.-]{1,100}$/.test(event.type) ? event.type : null;
    if (["deposit.settled", "crypto_deposit.settled"].includes(event.type)) {
      const processed = await processDepositEvent(admin, eventId);
      result = "processed";
      message = "Signed delivery confirmed; deposit processing completed";
      response = json(processed);
    } else if (["checkout_session.paid", "checkout_session.overpaid"].includes(event.type)) {
      const processed = await processCheckoutEvent(admin, event);
      result = "processed";
      message = "Signed delivery confirmed; checkout processing completed";
      response = json(processed);
    } else {
      if (typeof event.type === "string" && event.type.startsWith("checkout_session.") && typeof event.resource_id === "string") {
        const status = event.type.slice("checkout_session.".length);
        await admin.from("boundlesspay_checkouts").update({ status, updated_at: new Date().toISOString() }).eq("environment", environment).eq("session_id", event.resource_id).neq("status", "paid");
      }
      result = "received";
      message = "Signed delivery confirmed; no deposit action required";
      response = json({ received: true, ignored: true });
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "boundlesspay_webhook_failed", event_id: eventId, event_type: eventType, error: error instanceof Error ? error.message : String(error) }));
    response = paymentError(error);
    result = eventVerified ? "processing_failed" : "rejected";
    message = error instanceof PaymentError ? error.message : "Notification could not be processed";
  }
  try {
    const { error } = await adminClient().rpc("boundlesspay_record_webhook_delivery", {
      _environment: environment, _event_id: eventId, _event_type: eventType,
      _signature_valid: signatureValid, _event_verified: eventVerified,
      _response_status: response.status, _result: result, _message: message,
    });
    if (error) throw error;
  } catch {
    // Retry is safe: deposit crediting is idempotent. Never report saved verification if logging failed.
    return json({ error: "Could not save webhook delivery status; please retry" }, 503);
  }
  return response;
});