import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { requireSecuritySession } from "../_shared/securitySession.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  { const gate = await requireSecuritySession(req); if (gate) return gate; }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: corsHeaders,
      });
    }

    // Validate user
    const anonClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user }, error: userError } = await anonClient.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: corsHeaders,
      });
    }

    const userId = user.id;
    const { marketId, optionId, side, amount, price, shares, insuranceTier } = await req.json();

    // Validate inputs
    if (!marketId || !side || !amount || !price || !shares) {
      return new Response(JSON.stringify({ error: "Missing required fields" }), {
        status: 400, headers: corsHeaders,
      });
    }
    if (amount <= 0 || shares <= 0 || price <= 0) {
      return new Response(JSON.stringify({ error: "Invalid amounts" }), {
        status: 400, headers: corsHeaders,
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Blocked accounts cannot trade, even with a still-valid session.
    const { data: blockState } = await supabase
      .from("profiles").select("is_blocked").eq("id", userId).maybeSingle();
    if (blockState?.is_blocked) {
      return new Response(JSON.stringify({ error: "Account is blocked" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Validate market is active and not expired
    const { data: marketCheck, error: marketCheckErr } = await supabase
      .from("markets")
      .select("status, end_date, creator_wallet, market_type, api_key_id, participants")
      .eq("id", marketId)
      .single();

    if (marketCheckErr || !marketCheck) {
      return new Response(JSON.stringify({ error: "Market not found" }), {
        status: 404, headers: corsHeaders,
      });
    }

    if (marketCheck.status !== "active") {
      const statusMessages: Record<string, string> = {
        pending: "This market is still awaiting approval. Please wait for it to be reviewed.",
        ended: "This market has ended and is no longer accepting predictions.",
        resolved: "This market has already been resolved.",
        cancelled: "This market has been cancelled.",
      };
      const msg = statusMessages[marketCheck.status] || "This market is not currently active.";
      return new Response(JSON.stringify({ error: msg }), {
        status: 400, headers: corsHeaders,
      });
    }

    const today = new Date().toISOString().split("T")[0];
    if (marketCheck.end_date < today) {
      return new Response(JSON.stringify({ error: "Market has ended" }), {
        status: 400, headers: corsHeaders,
      });
    }

    const isMultiOrRangeMarket = marketCheck.market_type === "multi" || marketCheck.market_type === "range";

    // ── Server-side price validation ──
    // Prevent client from sending a manipulated price
    if (!isMultiOrRangeMarket) {
      const { data: serverMarket } = await supabase
        .from("markets")
        .select("yes_price, no_price")
        .eq("id", marketId)
        .single();

      if (serverMarket) {
        const serverPrice = side === "yes"
          ? Math.round(Number(serverMarket.yes_price) * 100)
          : Math.round(Number(serverMarket.no_price) * 100);
        // Allow up to 2% tolerance for AMM movement between client fetch and server execution
        const tolerance = Math.max(2, serverPrice * 0.02);
        if (Math.abs(price - serverPrice) > tolerance) {
          console.warn("place-bet rejected: price moved", { marketId, optionId, side, price });
          return new Response(JSON.stringify({ error: "Price has moved. Please refresh and try again." }), {
            status: 400, headers: corsHeaders,
          });
        }
      }
    } else if (optionId) {
      const { data: serverOption } = await supabase
        .from("market_options")
        .select("price")
        .eq("id", optionId)
        .single();

      if (serverOption) {
        const serverPrice = Math.round(Number(serverOption.price) * 100);
        const tolerance = Math.max(2, serverPrice * 0.02);
        if (Math.abs(price - serverPrice) > tolerance) {
          console.warn("place-bet rejected: price moved", { marketId, optionId, side, price });
          return new Response(JSON.stringify({ error: "Price has moved. Please refresh and try again." }), {
            status: 400, headers: corsHeaders,
          });
        }
      }
    }

    if (!isMultiOrRangeMarket && side !== "yes" && side !== "no") {
      return new Response(JSON.stringify({ error: "Invalid side" }), {
        status: 400, headers: corsHeaders,
      });
    }

    if (isMultiOrRangeMarket) {
      if (!optionId) {
        return new Response(JSON.stringify({ error: "Option selection is required for this market" }), {
          status: 400, headers: corsHeaders,
        });
      }

      const { data: selectedOption, error: selectedOptionError } = await supabase
        .from("market_options")
        .select("id")
        .eq("id", optionId)
        .eq("market_id", marketId)
        .maybeSingle();

      if (selectedOptionError || !selectedOption) {
        return new Response(JSON.stringify({ error: "Invalid market option" }), {
          status: 400, headers: corsHeaders,
        });
      }
    }

    const normalizedSide = isMultiOrRangeMarket ? "yes" : side;

    // Fetch commission settings
    const { data: commData } = await supabase
      .from("commission_settings")
      .select("prediction_fee_percent, admin_fee_percent, creator_fee_percent, creator_fee_blue_percent, creator_fee_gold_percent, referrer_commission_percent, referral_reward_amount, bc400_pool_percent, osure_enabled, osure_25_premium, osure_50_premium, osure_100_premium, min_first_prediction")
      .limit(1)
      .single();

    // Creator's first prediction must meet the admin-set minimum
    const minFirstPrediction = Number((commData as any)?.min_first_prediction ?? 5);
    if (marketCheck.creator_wallet === userId && Number((marketCheck as any).participants || 0) === 0 && amount < minFirstPrediction) {
      return new Response(JSON.stringify({ error: `Minimum first prediction is $${minFirstPrediction}` }), { status: 400, headers: corsHeaders });
    }

    // Single flat prediction fee
    const predictionFeePercent = Number(commData?.prediction_fee_percent ?? 10) / 100;
    const totalFees = amount * predictionFeePercent;

    // Internal splits (these are % of the fee amount, must sum to 100)
    const referrerSplit = Number(commData?.referrer_commission_percent ?? 0) / 100;
    const bc400Split = Number((commData as any)?.bc400_pool_percent ?? 0) / 100;

    // Determine creator split based on verification level
    let creatorSplit = 0;
    let creatorId: string | null = null;
    if (marketCheck.creator_wallet) {
      const { data: creatorProfile } = await supabase
        .from("profiles")
        .select("id, verification_level")
        .eq("id", marketCheck.creator_wallet)
        .single();

      if (creatorProfile) {
        creatorId = creatorProfile.id;
        const level = creatorProfile.verification_level || "none";
        if (level === "gold") {
          creatorSplit = Number(commData?.creator_fee_gold_percent ?? 30) / 100;
        } else if (level === "blue") {
          creatorSplit = Number(commData?.creator_fee_blue_percent ?? 30) / 100;
        } else {
          creatorSplit = Number(commData?.creator_fee_percent ?? 30) / 100;
        }
      }
    }

    // Look up trader's referrer for per-trade commission
    let referrerId: string | null = null;
    if (referrerSplit > 0) {
      const { data: traderProfile } = await supabase
        .from("profiles")
        .select("referred_by")
        .eq("id", userId)
        .single();
      referrerId = traderProfile?.referred_by || null;
    }

    // Calculate actual amounts from fee splits
    // Admin keeps the remainder after splits — no separate adminAmount needed
    // Round to 2 decimals and enforce $0.01 minimum to avoid $0.00 spam
    const creatorAmountRaw = totalFees * creatorSplit;
    const creatorAmount = creatorAmountRaw >= 0.01 ? Math.round(creatorAmountRaw * 100) / 100 : 0;
    const referrerAmountRaw = referrerId ? totalFees * referrerSplit : 0;
    const referrerAmount = referrerAmountRaw >= 0.01 ? Math.round(referrerAmountRaw * 100) / 100 : 0;
    const bc400AmountRaw = totalFees * bc400Split;
    const bc400Amount = bc400AmountRaw >= 0.01 ? Math.round(bc400AmountRaw * 100) / 100 : 0;
    const netAmount = amount - totalFees;
    const totalCost = amount;
    // Recalculate shares server-side based on net amount (amount minus fee)
    const actualShares = netAmount / (price / 100);

    // ── oSURE Insurance ──
    let insurancePremium = 0;
    let normalizedTier: number | null = null;
    const osureEnabled = (commData as any)?.osure_enabled !== false;

    if (insuranceTier && osureEnabled && [25, 50, 100].includes(insuranceTier)) {
      normalizedTier = insuranceTier / 100; // 0.25, 0.50, 1.00
      let premiumPercent = 0;
      if (insuranceTier === 25) premiumPercent = Number((commData as any)?.osure_25_premium ?? 10);
      else if (insuranceTier === 50) premiumPercent = Number((commData as any)?.osure_50_premium ?? 20);
      else if (insuranceTier === 100) premiumPercent = Number((commData as any)?.osure_100_premium ?? 30);
      insurancePremium = Math.round(amount * (premiumPercent / 100) * 100) / 100;
    }

    // Check balance
    const { data: balData } = await supabase
      .from("balances")
      .select("amount, bonus_balance, insurance_balance")
      .eq("user_id", userId)
      .eq("currency", "USDT")
      .single();

    const currentBalance = Number(balData?.amount || 0);
    const currentBonus = Number(balData?.bonus_balance || 0);
    const currentInsurance = Number(balData?.insurance_balance || 0);

    // Bonus (referral) balance can ONLY be used to pay fees, not the bet itself
    const bonusForFees = Math.min(currentBonus, totalFees);
    const feesFromMain = totalFees - bonusForFees;
    const mainDeduct = netAmount + feesFromMain + insurancePremium;

    // Pre-check: main balance must cover bet + remaining fees + insurance
    if (mainDeduct > currentBalance) {
      console.warn("place-bet rejected: insufficient balance", { userId, amount });
      return new Response(JSON.stringify({ error: "Insufficient balance" }), {
        status: 400, headers: corsHeaders,
      });
    }

    // Atomic debit with row-level lock to prevent race conditions
    const { data: debitResult } = await supabase.rpc("debit_balance_atomic", {
      _user_id: userId,
      _main_deduct: mainDeduct,
      _bonus_deduct: bonusForFees,
    });

    if (!debitResult?.success) {
      return new Response(JSON.stringify({ error: debitResult?.error || "Insufficient balance" }), {
        status: 400, headers: corsHeaders,
      });
    }

    // --- Credit entire total fee to platform pool ---
    const adminCreditTotal = totalFees + insurancePremium;
    if (adminCreditTotal > 0) {
      await supabase.rpc("adjust_platform_pool", { _delta: adminCreditTotal });
    }

    // --- Queue commissions for 48-hour deferred release ---
    const releasesAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

    // Track inserted commission IDs for rollback on position failure
    const insertedCommissionIds: string[] = [];

    // Creator commission (queued)
    if (creatorId && creatorAmount > 0) {
      const { data: creatorComm } = await supabase.from("pending_commissions").insert({
        user_id: creatorId,
        market_id: marketId,
        amount: creatorAmount,
        type: "creator",
        status: "pending",
        releases_at: releasesAt,
      }).select("id").single();
      if (creatorComm) insertedCommissionIds.push(creatorComm.id);

      await supabase.from("notifications").insert({
        user_id: creatorId,
        title: "Creator Commission Earned! 🎉",
        message: `You earned $${creatorAmount.toFixed(2)} creator commission — it will be credited in 48 hours.`,
        type: "info",
        market_id: marketId,
      });
    }

    // Referrer commission (queued)
    if (referrerId && referrerAmount > 0) {
      const { data: refComm } = await supabase.from("pending_commissions").insert({
        user_id: referrerId,
        market_id: marketId,
        amount: referrerAmount,
        type: "referral",
        status: "pending",
        releases_at: releasesAt,
      }).select("id").single();
      if (refComm) insertedCommissionIds.push(refComm.id);

      await supabase.from("notifications").insert({
        user_id: referrerId,
        title: "Referral Commission Earned! 💰",
        message: `You earned $${referrerAmount.toFixed(2)} referral commission — it will be credited in 48 hours.`,
        type: "referral",
        market_id: marketId,
      });
    }

    // BC400 pool (queued)
    if (bc400Amount > 0) {
      const { data: bc400Comm } = await supabase.from("pending_commissions").insert({
        user_id: "00000000-0000-0000-0000-000000000000",
        market_id: marketId,
        amount: bc400Amount,
        type: "bc400",
        status: "pending",
        releases_at: releasesAt,
      }).select("id").single();
      if (bc400Comm) insertedCommissionIds.push(bc400Comm.id);
    }

    // Partner revenue share for API-created markets
    if (marketCheck.api_key_id) {
      try {
        const { data: apiKey } = await supabase
          .from("api_keys")
          .select("id, affiliate_commission_percent")
          .eq("id", marketCheck.api_key_id)
          .eq("is_active", true)
          .maybeSingle();

        if (apiKey) {
          const partnerPercent = Number(apiKey.affiliate_commission_percent || 5) / 100;
          const partnerAmountRaw = totalFees * partnerPercent;
          const partnerAmount = partnerAmountRaw >= 0.01 ? Math.round(partnerAmountRaw * 100) / 100 : 0;

          if (partnerAmount > 0) {
            const { data: partnerComm } = await supabase.from("pending_commissions").insert({
              user_id: "00000000-0000-0000-0000-000000000000",
              market_id: marketId,
              amount: partnerAmount,
              type: "partner",
              status: "pending",
              releases_at: releasesAt,
            }).select("id").single();
            if (partnerComm) insertedCommissionIds.push(partnerComm.id);

            // Track in affiliate_earnings
            await supabase.from("affiliate_earnings").insert({
              api_key_id: apiKey.id,
              transaction_id: "00000000-0000-0000-0000-000000000000",
              bet_amount: amount,
              fee_amount: totalFees,
              commission_percent: apiKey.affiliate_commission_percent || 5,
              commission_amount: partnerAmount,
              status: "pending",
            });
          }
        }
      } catch (partnerErr) {
        console.warn("Partner revenue share tracking failed (non-critical):", partnerErr);
      }
    }

    const poolAmount = netAmount;

    // Insert position with server-calculated shares (+ insurance data)
    const positionInsert: Record<string, unknown> = {
      user_id: userId,
      market_id: marketId,
      option_id: optionId || null,
      side: normalizedSide,
      shares: actualShares,
      avg_price: price / 100,
    };
    if (normalizedTier !== null) {
      positionInsert.insurance_tier = normalizedTier;
      positionInsert.insurance_premium = insurancePremium;
    }

    const { data: insertedPos, error: posError } = await supabase.from("positions").insert(positionInsert).select("id").single();
    if (posError || !insertedPos) {
      console.error("Position insert error:", posError);
      // Refund user balance atomically
      await supabase.rpc("adjust_balance", { _user_id: userId, _delta: mainDeduct, _bonus_delta: bonusForFees });

      // Reverse platform pool credit to prevent phantom revenue
      if (adminCreditTotal > 0) {
        await supabase.rpc("adjust_platform_pool", { _delta: -adminCreditTotal });
      }

      // Delete pending commissions that were just inserted for this trade (by ID)
      if (insertedCommissionIds.length > 0) {
        await supabase
          .from("pending_commissions")
          .delete()
          .in("id", insertedCommissionIds);
      }

      return new Response(JSON.stringify({ error: "Failed to create position" }), {
        status: 500, headers: corsHeaders,
      });
    }

    // Insert insurance_claims record if insured
    if (normalizedTier !== null && insertedPos) {
      const claimAmount = netAmount * normalizedTier;
      await supabase.from("insurance_claims").insert({
        user_id: userId,
        position_id: insertedPos.id,
        market_id: marketId,
        tier: normalizedTier,
        premium_paid: insurancePremium,
        claim_amount: claimAmount,
        status: "pending",
      });
    }

    // Insert transaction
    await supabase.from("transactions").insert({
      user_id: userId,
      type: "buy",
      amount: totalCost,
      market_id: marketId,
      option_id: optionId || null,
      side: normalizedSide,
      shares: actualShares,
      price: price / 100,
      status: "confirmed",
    });

    // Update market volume, participants & AMM prices atomically
    const isMulti = isMultiOrRangeMarket;
    await supabase.rpc("buy_update_market_prices", {
      _market_id: marketId,
      _side: normalizedSide,
      _pool_amount: poolAmount,
      _bet_amount: amount,
      _is_multi: isMulti,
    });

    // Multi-option: rebalance option prices
    if (isMulti && optionId) {
      const { data: allOptions } = await supabase
        .from("market_options")
        .select("id, price")
        .eq("market_id", marketId);

      if (allOptions && allOptions.length > 0) {
        const { data: mkt } = await supabase
          .from("markets")
          .select("volume, liquidity")
          .eq("id", marketId)
          .single();

        const totalLiq = Number(mkt?.volume || 0) + 100;
        const impact = Math.min(poolAmount / totalLiq, 0.15);
        const selectedOpt = allOptions.find((o: any) => o.id === optionId);

        if (selectedOpt) {
          const newSelectedPrice = Math.min(0.99, Number(selectedOpt.price) + impact);

          await supabase.from("market_options")
            .update({ price: Math.round(newSelectedPrice * 100) / 100 })
            .eq("id", optionId);

          const othersTotal = allOptions
            .filter((o: any) => o.id !== optionId)
            .reduce((sum: number, o: any) => sum + Number(o.price), 0);

          if (othersTotal > 0) {
            const remaining = Math.max(0.01, 1 - newSelectedPrice);
            const scaleFactor = remaining / othersTotal;
            for (const opt of allOptions.filter((o: any) => o.id !== optionId)) {
              const newPrice = Math.max(0.01, Math.round(Number(opt.price) * scaleFactor * 100) / 100);
              await supabase.from("market_options").update({ price: newPrice }).eq("id", opt.id);
            }
          }
        }
      }
    }

    // Referral reward on first prediction is handled by the
    // handle_referral_reward database trigger — no duplicate logic needed.

    // Trigger limit order matching
    try {
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/match-limit-orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ market_id: marketId }),
      });
    } catch {
      // Non-critical
    }

    // Trigger copy-trade for followers
    try {
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/copy-trade`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({
          trader_user_id: userId,
          market_id: marketId,
          option_id: optionId || null,
          side: normalizedSide,
          amount: netAmount,
          price,
          shares: actualShares,
          trade_type: "prediction",
        }),
      });
    } catch {
      // Non-critical
    }

    return new Response(
      JSON.stringify({ success: true }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("place-bet error:", err);
    return new Response(
      JSON.stringify({ error: "Internal server error" }),
      { status: 500, headers: corsHeaders }
    );
  }
});
