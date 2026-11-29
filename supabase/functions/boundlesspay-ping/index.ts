import { authenticate, boundlesspay, config, corsHeaders, json, paymentError } from "../_shared/boundlesspay.ts";
import { verifyConnection } from "../_shared/boundlesspayVerification.ts";
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { admin } = await authenticate(req, true);
    const c = await config(admin);
    const result = await verifyConnection(c.environment,
      () => boundlesspay("/balances", c.environment),
      async environment => {
        const { data, error } = await admin.from("boundlesspay_config")
          .update({ connection_verified: true, updated_at: new Date().toISOString() })
          .eq("id", true).eq("environment", environment).select("id");
        if (error || data?.length !== 1) throw new Error("Connection verification could not be saved");
      });
    return json(result);
  } catch (error) { return paymentError(error); }
});
