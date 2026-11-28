import { z } from "npm:zod@3";
import { adminClient, corsHeaders, json, paymentError, PaymentError } from "../_shared/boundlesspay.ts";
import { verifyBoundlessPaySignature } from "../_shared/boundlesspayPolicy.ts";
import { processDepositEvent } from "../_shared/boundlesspayDeposits.ts";
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const raw = await req.text();
    if (raw.length > 262144) throw new PaymentError("Notification too large", 413);
    const valid = await verifyBoundlessPaySignature(raw, req.headers.get("BoundlessPay-Signature"), Deno.env.get("BOUNDLESSPAY_WEBHOOK_SECRET") ?? "");
    if (!valid) throw new PaymentError("Invalid payment notification signature", 401);
    const input = z.object({ id: z.string().min(1).max(200) }).safeParse(JSON.parse(raw));
    if (!input.success) throw new PaymentError("Invalid payment notification");
    return json(await processDepositEvent(adminClient(), input.data.id));
  } catch (error) { return paymentError(error); }
});