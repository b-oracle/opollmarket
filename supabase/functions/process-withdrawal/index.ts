import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendNotificationEmail } from "../_shared/notificationEmail.ts";
import { z } from "npm:zod@3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    const adminId = user.id;

    // Verify admin role
    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: isSuperAdmin } = await adminClient.rpc("has_role", {
      _user_id: adminId,
      _role: "super_admin",
    });

    if (!isSuperAdmin) {
      return new Response(JSON.stringify({ error: "Super Admin access required" }), {
        status: 403,
        headers: corsHeaders,
      });
    }

    const parsed = z.object({ withdrawal_id: z.string().uuid(), action: z.enum(["approve", "reject"]), admin_note: z.string().max(2000).optional(), tx_hash: z.string().max(255).optional() }).safeParse(await req.json());
    if (!parsed.success) return new Response(JSON.stringify({ error: "Invalid request" }), { status: 400, headers: corsHeaders });
    const { withdrawal_id, action, admin_note, tx_hash } = parsed.data;

    if (!withdrawal_id || !["approve", "reject"].includes(action)) {
      return new Response(
        JSON.stringify({ error: "Invalid request" }),
        { status: 400, headers: corsHeaders }
      );
    }

    // Finalize state, debit verification, fee and refund together under one row lock.
    const { data: claimResult, error: finalizeError } = await adminClient.rpc("finalize_manual_withdrawal", {
      _withdrawal_id: withdrawal_id,
      _action: action,
      _actor_id: adminId,
      _note: admin_note ?? null,
      _tx_hash: tx_hash ?? null,
    });

    if (!claimResult?.success) {
      return new Response(
        JSON.stringify({ error: finalizeError?.message || claimResult?.error || "Withdrawal not found or already processed" }),
        { status: 409, headers: corsHeaders }
      );
    }

    const withdrawal = {
      user_id: claimResult.user_id,
      amount: claimResult.amount,
      wallet_address: claimResult.wallet_address,
      crypto_currency: claimResult.crypto_currency,
    };

    if (action === "approve") {

      // Notify user
      await adminClient.from("notifications").insert({
        user_id: withdrawal.user_id,
        title: "Withdrawal Approved",
        message: `Your withdrawal of $${Number(withdrawal.amount).toFixed(2)} has been processed.`,
        type: "withdrawal",
      });

      await sendNotificationEmail({
        admin: adminClient as any,
        userId: withdrawal.user_id,
        templateName: "withdrawal-completed",
        prefKey: "email_withdrawal_completed",
        idempotencyKey: `withdrawal-approved-${withdrawal_id}`,
        templateData: { amount: Number(withdrawal.amount), status: "approved" },
      });
    } else {

      // Notify user
      await adminClient.from("notifications").insert({
        user_id: withdrawal.user_id,
        title: "Withdrawal Rejected",
        message: `Your withdrawal of $${Number(withdrawal.amount).toFixed(2)} was rejected.${admin_note ? " Reason: " + admin_note : ""} Funds have been refunded.`,
        type: "withdrawal",
      });

      await sendNotificationEmail({
        admin: adminClient as any,
        userId: withdrawal.user_id,
        templateName: "withdrawal-completed",
        prefKey: "email_withdrawal_completed",
        idempotencyKey: `withdrawal-rejected-${withdrawal_id}`,
        templateData: { amount: Number(withdrawal.amount), status: "rejected", reason: admin_note || undefined },
      });
    }

    return new Response(
      JSON.stringify({ success: true }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("process-withdrawal error:", err);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: corsHeaders }
    );
  }
});
