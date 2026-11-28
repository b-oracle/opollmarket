import { authenticate, boundlesspay, config, corsHeaders, json, paymentError } from "../_shared/boundlesspay.ts";
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { admin } = await authenticate(req, true);
    const c = await config(admin);
    await boundlesspay("/balances", c.environment);
    return json({ connected: true, environment: c.environment });
  } catch (error) { return paymentError(error); }
});
