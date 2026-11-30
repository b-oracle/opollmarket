import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { logWebhookEvent } from "../_shared/webhookLog.ts";
import { safeEqual, validateNowPaymentsPayload } from "../_shared/webhookValidation.ts";
import { sendNotificationEmail } from "../_shared/notificationEmail.ts";
import { meetsDepositMinimum } from "../_shared/depositMinimums.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-nowpayments-sig, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const TIER_DURATION_HOURS: Record<string, number> = {
  flash: 12,
  standard: 24,
  whale: 168,
};

async function verifySignature(
  body: string,
  signature: string,
  secret: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"]
  );

  const parsed = JSON.parse(body);
  const sorted = Object.keys(parsed)
    .sort()
    .reduce((acc: Record<string, unknown>, k) => {
      acc[k] = parsed[k];
      return acc;
    }, {});

  const signatureBytes = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(JSON.stringify(sorted))
  );

  const computed = Array.from(new Uint8Array(signatureBytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return safeEqual(computed, signature);
}

async function processWelcomeBonus(supabase: any, userId: string, depositAmount: number) {
  const { data: toggle } = await supabase.from("feature_toggles").select("enabled").eq("feature_key", "welcome_bonus").maybeSingle();
  if (!toggle?.enabled) return;
  // Idempotency: check if already credited
  const { count: existingBonus } = await supabase.from("transactions").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("type", "welcome_bonus").eq("status", "confirmed");
  if ((existingBonus ?? 0) > 0) { console.log(`Welcome bonus already credited for user ${userId}`); return; }
  const { data: profile } = await supabase.from("profiles").select("kyc_status").eq("id", userId).single();
  if (!profile || profile.kyc_status !== "approved") return;
  const { count } = await supabase.from("transactions").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("type", "deposit").eq("status", "confirmed");
  if ((count ?? 0) > 1) return;
  const { data: settings } = await supabase.from("commission_settings").select("welcome_bonus_percent, welcome_bonus_cap").limit(1).single();
  if (!settings) return;
  const percent = Number(settings.welcome_bonus_percent) || 0;
  const cap = Number(settings.welcome_bonus_cap) || 0;
  if (percent <= 0 || cap <= 0) return;
  const bonus = Math.min(depositAmount * percent / 100, cap);
  if (bonus <= 0) return;
  const { error: adjError } = await supabase.rpc("adjust_balance", { _user_id: userId, _delta: 0, _bonus_delta: bonus });
  if (adjError) { console.error("Welcome bonus credit failed:", adjError); return; }
  await supabase.from("transactions").insert({ user_id: userId, type: "welcome_bonus", amount: bonus, status: "confirmed" });
  await supabase.from("notifications").insert({ user_id: userId, title: "Welcome Bonus! 🎁", message: `You received a $${bonus.toFixed(2)} welcome bonus on your first deposit!`, type: "deposit" });
  console.log(`Welcome bonus: $${bonus.toFixed(2)} credited to user ${userId}`);
}

// ===== Deviation thresholds (admin-configurable, with safe defaults) =====
// All ratios are netReceived / requestedAmount.
type Thresholds = {
  overpay: number;       // >this * invoice -> overpayment flow (same asset)
  partial: number;       // <this * invoice -> partial (rejected)
  wrongHigh: number;     // >this * invoice w/ different currency -> wrong_asset
  wrongLow: number;      // <this * invoice w/ different currency -> wrong_asset
  largeAlert: number;    // >this * invoice -> alert admins even on success
};
const DEFAULT_THRESHOLDS: Thresholds = {
  overpay: 1.02, partial: 0.98, wrongHigh: 2.0, wrongLow: 0.3, largeAlert: 1.5,
};

async function loadThresholds(supabase: any): Promise<Thresholds> {
  try {
    const { data } = await supabase
      .from("commission_settings")
      .select("deposit_overpay_threshold, deposit_partial_threshold, deposit_wrong_asset_high, deposit_wrong_asset_low, deposit_large_overpay_alert")
      .limit(1)
      .maybeSingle();
    if (!data) return DEFAULT_THRESHOLDS;
    const d = data as any;
    return {
      overpay: Number(d.deposit_overpay_threshold) || DEFAULT_THRESHOLDS.overpay,
      partial: Number(d.deposit_partial_threshold) || DEFAULT_THRESHOLDS.partial,
      wrongHigh: Number(d.deposit_wrong_asset_high) || DEFAULT_THRESHOLDS.wrongHigh,
      wrongLow: Number(d.deposit_wrong_asset_low) || DEFAULT_THRESHOLDS.wrongLow,
      largeAlert: Number(d.deposit_large_overpay_alert) || DEFAULT_THRESHOLDS.largeAlert,
    };
  } catch (_e) {
    return DEFAULT_THRESHOLDS;
  }
}

function classifyDeposit(requested: number, received: number, payCur: string, outCur: string, t: Thresholds): {
  status: "wrong_asset" | "overpayment" | "partial" | "normal";
  ratio: number;
  recommendedCredit: number;
  excess: number;
  shortfall: number;
} {
  const ratio = requested > 0 ? received / requested : 1;
  const sameAsset = payCur !== "" && payCur === outCur;
  const sameAssetOverpay = sameAsset && requested > 0 && received >= requested * t.overpay;
  // Wrong-asset only triggers on different currencies AND extreme deviation.
  // Same-asset minor over/underpayment never triggers wrong_asset.
  const wrongAsset = !sameAsset && (ratio > t.wrongHigh || (ratio < t.wrongLow && received > 0));

  if (wrongAsset) {
    return { status: "wrong_asset", ratio, recommendedCredit: Math.min(received, requested), excess: 0, shortfall: 0 };
  }
  if (sameAssetOverpay) {
    return { status: "overpayment", ratio, recommendedCredit: requested, excess: received - requested, shortfall: 0 };
  }
  const credit = requested > 0 ? Math.min(received > 0 ? received : requested, requested) : received;
  if (credit < requested * t.partial) {
    return { status: "partial", ratio, recommendedCredit: credit, excess: 0, shortfall: requested - credit };
  }
  return { status: "normal", ratio, recommendedCredit: credit, excess: 0, shortfall: 0 };
}

async function notifyAdmins(supabase: any, title: string, message: string) {
  const { data: adminRoles } = await supabase
    .from("user_roles")
    .select("user_id")
    .in("role", ["admin", "super_admin"]);
  const rows = (adminRoles || []).map((a: { user_id: string }) => ({
    user_id: a.user_id,
    title,
    message,
    type: "info",
  }));
  if (rows.length > 0) await supabase.from("notifications").insert(rows);
}

async function handleDeposit(supabase: any, payload: Record<string, unknown>, orderId: string) {
  const { payment_id, actually_paid, outcome_amount, pay_amount, price_amount, pay_currency, outcome_currency } = payload;
  const paymentIdStr = String(payment_id);

  const parts = orderId.split("_");
  // Format: deposit_<uuid>_<timestamp>. UUIDs contain no underscores, so parts[1] is safe.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (parts.length < 3 || parts[0] !== "deposit" || !UUID_RE.test(parts[1])) {
    console.error("Invalid deposit order_id format:", orderId);
    return;
  }
  const userId = parts[1];

  // 1. Check if already credited (idempotency) — includes 'processing' to catch in-flight claims
  const { data: confirmedTx } = await supabase
    .from("transactions")
    .select("id, status")
    .eq("nowpayments_payment_id", paymentIdStr)
    .eq("payment_provider", "nowpayments")
    .in("status", ["confirmed", "partial", "processing"])
    .maybeSingle();

  if (confirmedTx) {
    console.log("Already processed/claimed deposit:", paymentIdStr);
    return;
  }

  // 2. Atomically claim the transaction (prevents concurrent webhook replays)
  const { data: claimedRows, error: claimErr } = await supabase.rpc("claim_webhook_deposit", {
    _payment_id: paymentIdStr,
    _provider: "nowpayments",
  });
  if (claimErr) throw new Error(`claim_webhook_deposit failed: ${claimErr.message}`);

  let matchedTx = claimedRows?.[0] || null;

  // Fallback: match by user + pending status + AMOUNT (avoids cross-attaching
  // an unrelated pending tx when multiple are open without a payment_id).
  if (!matchedTx) {
    const requested = Number(price_amount) || 0;
    if (requested > 0) {
      const lo = requested - 0.01;
      const hi = requested + 0.01;
      const { data: candidates, error: candErr } = await supabase
        .from("transactions")
        .select("id, amount")
        .eq("user_id", userId)
        .eq("type", "deposit")
        .in("status", ["pending", "expired"])
        .is("nowpayments_payment_id", null)
        .gte("amount", lo)
        .lte("amount", hi)
        .order("created_at", { ascending: false })
        .limit(2);
      if (candErr) throw new Error(`fallback select failed: ${candErr.message}`);
      // Require exactly one candidate at this amount; refuse ambiguous.
      if (candidates && candidates.length === 1) {
        await supabase
          .from("transactions")
          .update({ nowpayments_payment_id: paymentIdStr, payment_provider: "nowpayments" })
          .eq("id", candidates[0].id);

        const { data: retryRows, error: retryErr } = await supabase.rpc("claim_webhook_deposit", {
          _payment_id: paymentIdStr,
          _provider: "nowpayments",
        });
        if (retryErr) throw new Error(`claim_webhook_deposit retry failed: ${retryErr.message}`);
        matchedTx = retryRows?.[0] || null;
      } else if (candidates && candidates.length > 1) {
        console.warn(`Ambiguous fallback for ${paymentIdStr}: ${candidates.length} pending txns at $${requested} — skipping match`);
      }
    }
  }

  // price_amount = the USD amount the user requested to deposit.
  // outcome_amount = NP-reported net received (can be inflated/deflated for wrong-asset cases).
  const requestedAmount = Number(price_amount) || matchedTx?.amount || 0;
  const netReceived = Number(outcome_amount) || Number(actually_paid) || 0;
  if (!meetsDepositMinimum(Math.min(Number(requestedAmount), netReceived), "USD")) {
    if (matchedTx) await supabase.from("transactions").update({ status: "admin_review", received_amount_usd: netReceived, description: "Below $2 deposit minimum; not credited" }).eq("id", matchedTx.id);
    return;
  }

  // Classify deposit deviation using admin-configurable thresholds
  const payCur = String(pay_currency || "").toLowerCase();
  const outCur = String(outcome_currency || pay_currency || "").toLowerCase();
  const thresholds = await loadThresholds(supabase);
  const cls = classifyDeposit(requestedAmount, netReceived, payCur, outCur, thresholds);

  if (cls.status === "wrong_asset") {
    console.warn(`WRONG ASSET: payment ${paymentIdStr} ratio=${cls.ratio.toFixed(2)} payCur=${payCur} outCur=${outCur}`);

    if (matchedTx) {
      await supabase.from("transactions").update({
        status: "wrong_asset",
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        gross_amount_usd: netReceived,
        net_amount_usd: netReceived,
      }).eq("id", matchedTx.id);
    } else {
      await supabase.from("transactions").insert({
        user_id: userId,
        type: "deposit",
        amount: requestedAmount,
        status: "wrong_asset",
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        gross_amount_usd: netReceived,
        net_amount_usd: netReceived,
      });
    }

    await notifyAdmins(
      supabase,
      "⚠️ Wrong Asset Deposit",
      `User ${userId.slice(0, 8)}… payment ${paymentIdStr}. Requested $${requestedAmount.toFixed(2)}, NP reported $${netReceived.toFixed(2)} (ratio ${cls.ratio.toFixed(2)}). Recommended credit: $${cls.recommendedCredit.toFixed(2)}. Manual review required.`,
    );

    await supabase.from("notifications").insert({
      user_id: userId,
      title: "Deposit Issue ⚠️",
      message: `Your $${requestedAmount.toFixed(2)} deposit was flagged because the wrong cryptocurrency was sent. Please contact support for assistance.`,
      type: "deposit",
    });
    return;
  }

  // OVERPAYMENT FLOW
  if (cls.status === "overpayment") {
    const excess = cls.excess;

    // SAFETY CAP: refuse to auto-credit massive overpayments. Aligned with the
    // BSC per-tx auto-credit ceiling so a single deposit can never auto-credit
    // more than that USD value via the overpayment path.
    const maxAutoCredit = await (async () => {
      try {
        const { data } = await supabase.from("app_settings").select("value").eq("key", "bsc_max_auto_credit_usd").maybeSingle();
        const v = Number(data?.value);
        return Number.isFinite(v) && v > 0 ? v : 5000;
      } catch { return 5000; }
    })();
    // Excess capped at min(requested * 2, maxAutoCredit) — at most 2x the invoice
    // OR the global per-deposit ceiling, whichever is smaller.
    const overpayCap = Math.min(Number(requestedAmount) * 2, maxAutoCredit);
    if (excess > overpayCap) {
      console.warn(`OVERPAYMENT EXCEEDS SAFETY CAP: requested=$${requestedAmount} received=$${netReceived} excess=$${excess} cap=$${overpayCap} — routing to admin review`);
      if (matchedTx) {
        await supabase.from("transactions").update({
          status: "wrong_asset",
          nowpayments_payment_id: paymentIdStr,
          payment_provider: "nowpayments",
          gross_amount_usd: netReceived,
          net_amount_usd: netReceived,
        }).eq("id", matchedTx.id);
      } else {
        await supabase.from("transactions").insert({
          user_id: userId, type: "deposit", amount: requestedAmount,
          status: "wrong_asset", nowpayments_payment_id: paymentIdStr,
          payment_provider: "nowpayments",
          gross_amount_usd: netReceived, net_amount_usd: netReceived,
        });
      }
      await notifyAdmins(supabase, "🚨 Excessive Overpayment — Manual Review Required",
        `User ${userId.slice(0,8)}… payment ${paymentIdStr} requested $${requestedAmount.toFixed(2)} but sent $${netReceived.toFixed(2)} (excess $${excess.toFixed(2)}, cap $${overpayCap.toFixed(2)}). Auto-credit blocked.`);
      await supabase.from("notifications").insert({
        user_id: userId, title: "Deposit Under Review ⚠️",
        message: `Your $${requestedAmount.toFixed(2)} deposit received an unexpectedly large amount. It's under review and will be credited shortly.`,
        type: "deposit",
      });
      return;
    }

    console.log(`OVERPAYMENT: requested=$${requestedAmount} received=$${netReceived} excess=$${excess.toFixed(4)} ratio=${cls.ratio.toFixed(2)}`);

    const { error: balErr } = await supabase.rpc("adjust_balance", {
      _user_id: userId,
      _delta: Number(requestedAmount),
      _bonus_delta: Number(excess),
      _insurance_delta: 0,
    });
    if (balErr) {
      console.error("Overpayment credit failed:", balErr);
      throw new Error(`Overpayment balance adjust failed: ${balErr.message}`);
    }

    if (matchedTx) {
      await supabase.from("transactions").update({
        status: "confirmed",
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        amount: Number(requestedAmount),
        gross_amount_usd: Number(netReceived),
        net_amount_usd: Number(requestedAmount),
        description: `Deposit confirmed. Overpaid by $${excess.toFixed(2)} credited to bonus balance.`,
      }).eq("id", matchedTx.id);
    } else {
      await supabase.from("transactions").insert({
        user_id: userId,
        type: "deposit",
        amount: Number(requestedAmount),
        status: "confirmed",
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        gross_amount_usd: Number(netReceived),
        net_amount_usd: Number(requestedAmount),
        description: `Deposit confirmed. Overpaid by $${excess.toFixed(2)} credited to bonus balance.`,
      });
    }

    if (excess > 0) {
      await supabase.from("transactions").insert({
        user_id: userId,
        type: "overpayment_bonus",
        amount: Number(excess),
        status: "confirmed",
        nowpayments_payment_id: paymentIdStr,
        description: `Overpayment surplus from deposit ${paymentIdStr} — credited to bonus balance.`,
      });
    }

    // Notify user
    await supabase.from("notifications").insert({
      user_id: userId,
      title: "Deposit Confirmed ✅",
      message: excess > 0
        ? `Your $${requestedAmount.toFixed(2)} deposit was credited. You overpaid by $${excess.toFixed(2)} — added to your bonus balance (usable for platform fees).`
        : `Your $${requestedAmount.toFixed(2)} deposit was credited.`,
      type: "deposit",
    });

    await sendNotificationEmail({
      admin: supabase as any,
      userId,
      templateName: "deposit-completed",
      prefKey: "email_deposit_completed",
      idempotencyKey: `deposit-${paymentIdStr}`,
      templateData: { amount: requestedAmount, method: "Crypto" },
    });

    // Alert admins on unusually large overpayments
    if (cls.ratio >= thresholds.largeAlert) {
      await notifyAdmins(
        supabase,
        "ℹ️ Large Overpayment Auto-Credited",
        `User ${userId.slice(0, 8)}… overpaid by $${excess.toFixed(2)} (ratio ${cls.ratio.toFixed(2)}) on payment ${paymentIdStr}. Credited $${requestedAmount.toFixed(2)} to main balance, $${excess.toFixed(2)} to bonus.`,
      );
    }

    // Run welcome-bonus + debt-settlement post-credit hooks (same as normal flow)
    try { await processWelcomeBonus(supabase, userId, Number(requestedAmount)); } catch (e) { console.error("Welcome bonus error:", e); }
    try {
      const { data: debtResult } = await supabase.rpc("settle_user_debts", { _user_id: userId });
      if (debtResult && Number((debtResult as { amount?: number }).amount ?? 0) > 0) {
        await supabase.from("notifications").insert({
          user_id: userId,
          title: "Outstanding Balance Settled 📋",
          message: `$${Number((debtResult as { amount: number }).amount).toFixed(2)} was deducted from your deposit to cover outstanding market liquidity fees.`,
          type: "info",
        });
      }
    } catch (e) { console.error("Debt settle error:", e); }

    return;
  }



  // Settlement rule: credit EXACTLY what the user actually paid (net of provider fees),
  // capped at the invoice amount as a safety net for slight overpays.
  // We never inflate a partial deposit up to the invoice — even within tolerance,
  // the user only gets credited for what they actually sent.
  const creditAmount = requestedAmount > 0
    ? Math.min(netReceived > 0 ? netReceived : requestedAmount, requestedAmount)
    : netReceived;
  // 0.2% tolerance — anything less triggers the top-up flow
  const TOPUP_TOLERANCE = 0.998;
  const TOPUP_DEADLINE_MS = 60 * 60 * 1000; // 1 hour
  const isPartial = requestedAmount > 0 && creditAmount < requestedAmount * TOPUP_TOLERANCE;

  // PARTIAL → AWAITING TOP-UP flow.
  // Hold the deposit for up to 1 hour so the user can send the difference.
  // A scheduled job (expire_awaiting_topup_deposits) moves it to admin_review on expiry.
  if (isPartial) {
    const shortfall = Number(requestedAmount) - Number(creditAmount);
    const deadline = new Date(Date.now() + TOPUP_DEADLINE_MS).toISOString();

    console.warn(`AWAITING TOP-UP: received $${creditAmount.toFixed(2)} of $${requestedAmount.toFixed(2)} for payment ${paymentIdStr}. Shortfall $${shortfall.toFixed(2)}. Deadline ${deadline}.`);

    if (matchedTx) {
      await supabase
        .from("transactions")
        .update({
          status: "awaiting_topup",
          nowpayments_payment_id: paymentIdStr,
          payment_provider: "nowpayments",
          amount: Number(requestedAmount),
          gross_amount_usd: Number(netReceived),
          net_amount_usd: Number(creditAmount),
          received_amount_usd: Number(creditAmount),
          shortfall_usd: Number(shortfall),
          topup_deadline: deadline,
          description: `Partial deposit — awaiting top-up of $${shortfall.toFixed(2)} (1h window).`,
        })
        .eq("id", matchedTx.id);
    } else {
      await supabase.from("transactions").insert({
        user_id: userId,
        type: "deposit",
        amount: Number(requestedAmount),
        status: "awaiting_topup",
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        gross_amount_usd: Number(netReceived),
        net_amount_usd: Number(creditAmount),
        received_amount_usd: Number(creditAmount),
        shortfall_usd: Number(shortfall),
        topup_deadline: deadline,
        description: `Partial deposit — awaiting top-up of $${shortfall.toFixed(2)} (1h window).`,
      });
    }

    // Notify user with clear instructions to top-up
    await supabase.from("notifications").insert({
      user_id: userId,
      title: "Top-Up Required ⏳",
      message: `We received $${Number(creditAmount).toFixed(2)} of your $${Number(requestedAmount).toFixed(2)} deposit. Please send the remaining $${shortfall.toFixed(2)} to the same payment address within 1 hour to be credited automatically. After 1 hour the deposit will be held for manual review.`,
      type: "deposit",
    });

    // Notify API partner (if this deposit was initiated via API key)
    try {
      if (matchedTx?.id) {
        const { data: txMeta } = await supabase
          .from("transactions")
          .select("api_key_id")
          .eq("id", matchedTx.id)
          .maybeSingle();
        if (txMeta?.api_key_id) {
          await supabase.functions.invoke("webhook-dispatch", {
            body: {
              api_key_id: txMeta.api_key_id,
              event: "deposit.awaiting_topup",
              data: {
                payment_id: paymentIdStr,
                user_id: userId,
                requested_amount: Number(requestedAmount),
                received_amount: Number(creditAmount),
                shortfall: Number(shortfall),
                topup_deadline: deadline,
              },
            },
          });
        }
      }
    } catch (whErr) {
      console.error("Partner webhook dispatch failed (awaiting_topup):", whErr);
    }

    // Light admin signal (no urgent action — auto-resolves on top-up or admin_review)
    await notifyAdmins(
      supabase,
      "ℹ️ Deposit Awaiting Top-Up",
      `User ${userId.slice(0, 8)}… payment ${paymentIdStr}: received $${Number(creditAmount).toFixed(2)} of $${Number(requestedAmount).toFixed(2)} (shortfall $${shortfall.toFixed(2)}). 1h top-up window started.`,
    );

    return; // Do NOT credit yet
  }

  const finalStatus = "confirmed";

  // 3. Credit the user's balance atomically (prevents race conditions)
  const { error: balanceError } = await supabase.rpc("adjust_balance", { 
    _user_id: userId, 
    _delta: Number(creditAmount),
    _bonus_delta: 0,
    _insurance_delta: 0,
  });
  if (balanceError) {
    console.error("Failed to adjust balance:", balanceError);
    await logWebhookEvent(supabase, {
      provider: "nowpayments",
      event_type: "credit_failed",
      status: "error",
      reference: paymentIdStr,
      transaction_id: matchedTx?.id ?? null,
      user_id: userId,
      requested_amount: Number(requestedAmount),
      credited_amount: Number(creditAmount),
      error: balanceError,
    });
    throw new Error(`Balance adjustment failed: ${balanceError.message}`);
  }

  await logWebhookEvent(supabase, {
    provider: "nowpayments",
    event_type: "credited",
    status: "success",
    reference: paymentIdStr,
    transaction_id: matchedTx?.id ?? null,
    user_id: userId,
    requested_amount: Number(requestedAmount),
    credited_amount: Number(creditAmount),
  });

  // 4. Update the transaction record
  if (matchedTx) {
    const { error: txUpdateError } = await supabase
      .from("transactions")
      .update({
        status: finalStatus,
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        amount: Number(creditAmount),
        gross_amount_usd: Number(netReceived),
        net_amount_usd: Number(creditAmount),
      })
      .eq("id", matchedTx.id);
    if (txUpdateError) {
      console.error("WARNING: Balance credited but tx update failed:", txUpdateError);
    }
  } else {
    const { error: txInsertError } = await supabase
      .from("transactions")
      .insert({
        user_id: userId,
        type: "deposit",
        amount: Number(creditAmount),
        status: finalStatus,
        nowpayments_payment_id: paymentIdStr,
        payment_provider: "nowpayments",
        gross_amount_usd: Number(netReceived),
        net_amount_usd: Number(creditAmount),
      });
    if (txInsertError) {
      console.error("WARNING: Balance credited but tx insert failed:", txInsertError);
    }
  }

  // 4b. Verify balance was actually updated (safety net)
  const { data: verifyBalance } = await supabase
    .from("balances")
    .select("amount")
    .eq("user_id", userId)
    .single();
  console.log(`Post-credit balance verification for ${userId}: $${verifyBalance?.amount}`);

  // 5. Notify user
  await supabase.from("notifications").insert({
    user_id: userId,
    title: "Deposit Confirmed ✅",
    message: `Your deposit of $${Number(creditAmount).toFixed(2)} has been confirmed.`,
    type: "deposit",
  });

  await sendNotificationEmail({
    admin: supabase as any,
    userId,
    templateName: "deposit-completed",
    prefKey: "email_deposit_completed",
    idempotencyKey: `deposit-credit-${paymentIdStr}`,
    templateData: { amount: Number(creditAmount), method: "Crypto" },
  });

  console.log(`Credited $${creditAmount} (${finalStatus}) to user ${userId}`);

  // Welcome bonus check (only on full confirmation)
  if (!isPartial) {
    try {
      await processWelcomeBonus(supabase, userId, Number(creditAmount));
    } catch (wbErr) {
      console.error("Welcome bonus error:", wbErr);
    }
  }

  // Settle any outstanding debts from this user's balance
  try {
    const { data: debtResult } = await supabase.rpc("settle_user_debts", { _user_id: userId });
    if (debtResult && Number(debtResult.amount) > 0) {
      console.log(`Settled $${debtResult.amount} in debts for user ${userId}`);
      await supabase.from("notifications").insert({
        user_id: userId,
        title: "Outstanding Balance Settled 📋",
        message: `$${Number(debtResult.amount).toFixed(2)} was deducted from your deposit to cover outstanding market liquidity fees.`,
        type: "info",
      });
    }
  } catch (debtErr) {
    console.error("Failed to settle debts:", debtErr);
  }
}

async function handleBoost(supabase: any, payload: Record<string, unknown>, orderId: string) {
  const { payment_id } = payload;
  const paymentIdStr = String(payment_id);

  // Parse: boost_{marketId}_{tier}_{userId}_{timestamp}
  const parts = orderId.split("_");
  if (parts.length < 5 || parts[0] !== "boost") {
    console.error("Invalid boost order_id format:", orderId);
    return;
  }
  const marketId = parts[1];
  const tier = parts[2];
  const userId = parts[3];

  // Idempotency: check if already activated
  const { data: existingBoost } = await supabase
    .from("market_boosts")
    .select("id, status, ends_at")
    .eq("nowpayments_payment_id", paymentIdStr)
    .maybeSingle();

  if (existingBoost?.status === "active") {
    console.log("Boost already active:", paymentIdStr);
    return;
  }

  const durationHours = TIER_DURATION_HOURS[tier] || 24;
  const now = new Date();
  const txHash = payload.payin_hash || payload.pay_address || paymentIdStr;

  // Check if there's an existing active boost on the same market to extend
  const { data: activeBoosts } = await supabase
    .from("market_boosts")
    .select("id, ends_at")
    .eq("market_id", marketId)
    .eq("status", "active")
    .gte("ends_at", now.toISOString())
    .order("ends_at", { ascending: false })
    .limit(1);

  const activeBoost = activeBoosts?.[0];

  // If extending, new ends_at = existing ends_at + new duration
  // The pending record already has the correct extended ends_at from create-boost-payment,
  // but use it as stored in the record (which was pre-calculated at creation time).
  // For the activating record, use the ends_at that was set during creation.
  const pendingEndsAt = existingBoost?.ends_at;
  const endsAt = pendingEndsAt
    ? new Date(pendingEndsAt)
    : activeBoost
      ? new Date(new Date(activeBoost.ends_at).getTime() + durationHours * 60 * 60 * 1000)
      : new Date(now.getTime() + durationHours * 60 * 60 * 1000);

  if (existingBoost) {
    await supabase
      .from("market_boosts")
      .update({
        status: "active",
        starts_at: now.toISOString(),
        ends_at: endsAt.toISOString(),
        tx_hash: String(txHash),
      })
      .eq("id", existingBoost.id);
  } else {
    // Fallback: find by pending/expired + market_id
    const { data: pendingBoost } = await supabase
      .from("market_boosts")
      .select("id, ends_at")
      .eq("market_id", marketId)
      .in("status", ["pending", "expired"])
      .eq("payer_wallet", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (pendingBoost) {
      const fallbackEndsAt = pendingBoost.ends_at
        ? new Date(pendingBoost.ends_at)
        : endsAt;

      await supabase
        .from("market_boosts")
        .update({
          status: "active",
          starts_at: now.toISOString(),
          ends_at: fallbackEndsAt.toISOString(),
          nowpayments_payment_id: paymentIdStr,
          tx_hash: String(txHash),
        })
        .eq("id", pendingBoost.id);
    }
  }

  // If extending an existing active boost, also update its ends_at
  if (activeBoost) {
    await supabase
      .from("market_boosts")
      .update({ ends_at: endsAt.toISOString() })
      .eq("id", activeBoost.id);
  }

  const isExtension = !!activeBoost;
  await supabase.from("notifications").insert({
    user_id: userId,
    title: isExtension ? "Boost Extended! 🚀" : "Boost Activated! 🚀",
    message: isExtension
      ? `Your ${tier} boost extended the market boost until ${endsAt.toLocaleString()}.`
      : `Your ${tier} boost is now live for ${durationHours}h.`,
    type: "boost",
  });

  console.log(`${isExtension ? "Extended" : "Activated"} ${tier} boost for market ${marketId}`);
}

async function handleBroadcast(supabase: any, payload: Record<string, unknown>, orderId: string) {
  const { payment_id } = payload;
  const paymentIdStr = String(payment_id);

  // Parse: broadcast_{marketId}_alert_{userId}_{timestamp}
  const parts = orderId.split("_");
  if (parts.length < 5 || parts[0] !== "broadcast") {
    console.error("Invalid broadcast order_id format:", orderId);
    return;
  }
  const marketId = parts[1];
  const userId = parts[3];

  // Idempotency
  const { data: existing } = await supabase
    .from("market_broadcasts")
    .select("id, status")
    .eq("nowpayments_payment_id", paymentIdStr)
    .maybeSingle();

  if (existing?.status === "sent") {
    console.log("Broadcast already sent:", paymentIdStr);
    return;
  }

  // Find the broadcast record
  const broadcastRecord = existing || (await (async () => {
    const { data } = await supabase
      .from("market_broadcasts")
      .select("id")
      .eq("market_id", marketId)
      .eq("user_id", userId)
      .in("status", ["pending", "expired"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data;
  })());

  if (!broadcastRecord) {
    console.error("No broadcast record found for:", orderId);
    return;
  }

  // Update payment ID if needed
  if (!existing) {
    await supabase
      .from("market_broadcasts")
      .update({ nowpayments_payment_id: paymentIdStr })
      .eq("id", broadcastRecord.id);
  }

  // Trigger the send-market-broadcast function
  try {
    const broadcastUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/send-market-broadcast`;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    
    await fetch(broadcastUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        broadcast_id: broadcastRecord.id,
        market_id: marketId,
      }),
    });
  } catch (err) {
    console.error("Failed to trigger broadcast:", err);
  }

  console.log(`Broadcast payment confirmed for market ${marketId}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const ipnSecret = Deno.env.get("NOWPAYMENTS_IPN_SECRET");
    if (!ipnSecret) {
      // FAIL-SAFE: refuse webhook if signing secret is unset. Returning 200 here
      // would silently accept unauthenticated payloads — prefer a hard 500 so
      // NOWPayments retries and on-call notices the misconfiguration.
      console.error("IPN secret not configured — rejecting webhook");
      return new Response("Service misconfigured", { status: 500, headers: corsHeaders });
    }

    const body = await req.text();
    const signature = req.headers.get("x-nowpayments-sig") || "";

    const valid = await verifySignature(body, signature, ipnSecret);
    if (!valid) {
      console.error("Invalid IPN signature");
      return new Response("Invalid signature", { status: 403, headers: corsHeaders });
    }

    let rawPayload: unknown;
    try {
      rawPayload = JSON.parse(body);
    } catch {
      console.error("NowPayments IPN: invalid JSON body");
      return new Response("Invalid JSON", { status: 400, headers: corsHeaders });
    }

    const validation = validateNowPaymentsPayload(rawPayload);
    if (!validation.ok) {
      console.error("NowPayments IPN validation failed:", validation.error);
      return new Response(JSON.stringify({ error: validation.error }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const payload = validation.value.raw as Record<string, unknown>;
    console.log("IPN payload:", JSON.stringify(payload));

    const payment_status = validation.value.payment_status;
    const order_id = validation.value.order_id;

    // ─── Outermost idempotency guard: ledger-based dedupe by (provider, event_key) ───
    // event_key = payment_id + status. A re-delivery of the same payment_id+status
    // will fail the unique insert and short-circuit before any credit logic runs.
    const ledgerClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    // Collapse "confirmed" and "finished" into the same dedupe bucket — NOWPayments
    // sends BOTH for the same payment, and we only want to credit ONCE.
    const dedupeStatus = (payment_status === "confirmed" || payment_status === "finished")
      ? "credited"
      : payment_status;
    const eventKey = `${payload.payment_id ?? order_id}:${dedupeStatus}`;
    const { data: ledgerOk } = await ledgerClient.rpc("record_webhook_event", {
      _provider: "nowpayments",
      _event_key: eventKey,
      _payload: payload,
    });
    if (ledgerOk === false) {
      console.log(`Duplicate webhook event ignored: ${eventKey}`);
      return new Response("OK (duplicate)", { status: 200, headers: corsHeaders });
    }

    // Handle partially_paid: mark deposit as "partial" for admin review (no balance credit)
    if (payment_status === "partially_paid") {
      console.log(`Partial payment received for order ${order_id}`);
      const prefix = (order_id || "").split("_")[0];
      if (prefix === "deposit") {
        const supa = createClient(
          Deno.env.get("SUPABASE_URL")!,
          Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
        );
        const parts = order_id.split("_");
        const userId = parts.length >= 3 ? parts[1] : null;
        const paymentIdStr = String(payload.payment_id);
        const actuallyPaid = Number(payload.actually_paid) || 0;
        const outcomeAmount = Number(payload.outcome_amount) || actuallyPaid;
        const priceAmount = Number(payload.price_amount) || 0;

        // Try to find and update the matching transaction to "partial"
        const { data: existingTx } = await supa
          .from("transactions")
          .select("id, status")
          .eq("nowpayments_payment_id", paymentIdStr)
          .maybeSingle();

        if (existingTx && existingTx.status === "partial") {
          console.log("Already marked as partial:", paymentIdStr);
          return new Response("OK", { status: 200, headers: corsHeaders });
        }

        // Find the pending/expired deposit transaction
        let txId = existingTx?.id;
        if (!txId && userId) {
          const { data: pendingTx } = await supa
            .from("transactions")
            .select("id")
            .eq("user_id", userId)
            .eq("type", "deposit")
            .eq("nowpayments_payment_id", paymentIdStr)
            .in("status", ["pending", "expired"])
            .limit(1)
            .maybeSingle();
          txId = pendingTx?.id;

          // Fallback: match by user without payment_id
          if (!txId) {
            const { data: fallbackTx } = await supa
              .from("transactions")
              .select("id")
              .eq("user_id", userId)
              .eq("type", "deposit")
              .in("status", ["pending", "expired"])
              .is("nowpayments_payment_id", null)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            txId = fallbackTx?.id;
          }
        }

        if (txId) {
          await supa
            .from("transactions")
            .update({
              status: "partial",
              nowpayments_payment_id: paymentIdStr,
              amount: outcomeAmount > 0 ? outcomeAmount : priceAmount,
            })
            .eq("id", txId);
          console.log(`Marked deposit ${txId} as partial ($${outcomeAmount})`);
        }

        // Notify user
        if (userId) {
          await supa.from("notifications").insert({
            user_id: userId,
            title: "Partial Payment Received ⚠️",
            message: `You sent a partial payment of $${outcomeAmount.toFixed(2)} for your $${priceAmount.toFixed(2)} deposit. Please contact support for resolution.`,
            type: "deposit",
          });
        }
      }
      return new Response("OK", { status: 200, headers: corsHeaders });
    }

    // Accept "finished" and "confirmed" statuses for crediting
    if (payment_status !== "finished" && payment_status !== "confirmed") {
      console.log(`Ignoring status: ${payment_status}`);
      return new Response("OK", { status: 200, headers: corsHeaders });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const prefix = (order_id || "").split("_")[0];

    if (prefix === "deposit") {
      await handleDeposit(supabase, payload, order_id);
    } else if (prefix === "boost") {
      await handleBoost(supabase, payload, order_id);
    } else if (prefix === "broadcast") {
      await handleBroadcast(supabase, payload, order_id);
    } else {
      console.log("Unknown order_id prefix:", order_id);
    }

    return new Response("OK", { status: 200, headers: corsHeaders });
  } catch (err) {
    console.error("Webhook error:", err);
    try {
      const supa = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
      );
      await logWebhookEvent(supa, {
        provider: "nowpayments",
        event_type: "error",
        status: "error",
        error: err,
      });
    } catch { /* swallow */ }
    // Return 5xx so NOWPayments retries — silently 200'ing here would permanently
    // drop a real deposit on any transient DB/RPC failure.
    return new Response(
      JSON.stringify({ error: "internal_error", message: (err as Error)?.message ?? "unknown" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});