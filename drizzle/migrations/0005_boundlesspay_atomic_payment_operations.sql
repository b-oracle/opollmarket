CREATE OR REPLACE FUNCTION public.boundlesspay_credit_deposit(_environment text,_event_id text,_resource_id text,_event_type text,_user_id uuid,_amount_usd numeric,_amount_original numeric,_currency text,_exchange_rate numeric) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE e public.boundlesspay_events; t uuid; r jsonb;
BEGIN
IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
IF _environment NOT IN ('sandbox','live') OR _amount_usd IS NULL OR _amount_usd<=0 OR _amount_original<=0 OR _exchange_rate<=0 THEN RAISE EXCEPTION 'Invalid verified deposit'; END IF;
IF _environment='live' AND NOT EXISTS(SELECT 1 FROM public.boundlesspay_config WHERE id AND environment='live' AND connection_verified AND webhook_verified AND sandbox_verified) THEN RAISE EXCEPTION 'Live payments not verified'; END IF;
INSERT INTO public.boundlesspay_events(environment,event_id,resource_id,event_type,user_id,amount_usd,amount_original,currency,exchange_rate) VALUES(_environment,_event_id,_resource_id,_event_type,_user_id,_amount_usd,_amount_original,_currency,_exchange_rate) ON CONFLICT(environment,resource_id) DO NOTHING;
SELECT * INTO e FROM public.boundlesspay_events WHERE environment=_environment AND resource_id=_resource_id FOR UPDATE;
IF e.user_id<>_user_id OR e.amount_usd<>_amount_usd THEN RAISE EXCEPTION 'Deposit verification mismatch'; END IF;
IF e.status='credited' THEN RETURN e.id; END IF;
IF _environment='sandbox' THEN
INSERT INTO public.boundlesspay_test_balances(user_id,amount) VALUES(_user_id,_amount_usd) ON CONFLICT(user_id) DO UPDATE SET amount=boundlesspay_test_balances.amount+EXCLUDED.amount,updated_at=now();
ELSE
r:=public.adjust_balance_logged(_user_id,_amount_usd,0,0,'boundlesspay:'||_resource_id,'boundlesspay','Verified deposit',NULL);
IF NOT COALESCE((r->>'success')::boolean,false) THEN RAISE EXCEPTION 'Balance credit failed'; END IF;
INSERT INTO public.transactions(user_id,type,amount,status,payment_provider,nowpayments_payment_id,received_amount_usd,exchange_rate_ngn) VALUES(_user_id,'deposit',_amount_usd,'confirmed','boundlesspay',_resource_id,_amount_usd,_exchange_rate) RETURNING id INTO t;
PERFORM public.settle_user_debts(_user_id);
INSERT INTO public.notifications(user_id,title,message,type) VALUES(_user_id,'Deposit received','$'||_amount_usd::text||' has been credited.','deposit');
END IF;
UPDATE public.boundlesspay_events SET status='credited',transaction_id=t WHERE id=e.id;
RETURN e.id;
END $$;
REVOKE ALL ON FUNCTION public.boundlesspay_credit_deposit(text,text,text,text,uuid,numeric,numeric,text,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boundlesspay_credit_deposit(text,text,text,text,uuid,numeric,numeric,text,numeric) TO service_role;
CREATE OR REPLACE FUNCTION public.boundlesspay_reserve_withdrawal(_user_id uuid,_environment text,_kind text,_amount numeric,_payout_amount numeric,_payout_rate numeric,_idempotency_key text,_request_payload jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.commission_settings; p public.profiles; sec public.user_security_settings; c public.boundlesspay_config; tr public.boundlesspay_transfers; fee numeric; daily numeric; dep numeric; used numeric; wd uuid; tx uuid; r jsonb;
BEGIN
IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
PERFORM pg_advisory_xact_lock(hashtextextended('boundlesspay-withdraw:'||_user_id::text,0));
SELECT * INTO tr FROM public.boundlesspay_transfers WHERE user_id=_user_id AND environment=_environment AND idempotency_key=_idempotency_key;
IF FOUND THEN
IF tr.kind<>_kind OR tr.amount_usd<>_amount OR tr.request_payload<>_request_payload THEN RAISE EXCEPTION 'Idempotency key already used'; END IF;
RETURN to_jsonb(tr)||jsonb_build_object('is_new',false); END IF;
SELECT * INTO c FROM public.boundlesspay_config WHERE id=true;
IF c.environment<>_environment OR (_kind='fiat' AND NOT c.fiat_withdrawal) OR (_kind='crypto' AND NOT c.crypto_withdrawal) THEN RAISE EXCEPTION 'Provider not enabled'; END IF;
IF _environment='live' AND NOT(c.connection_verified AND c.webhook_verified AND c.sandbox_verified) THEN RAISE EXCEPTION 'Live payments not verified'; END IF;
IF _environment='sandbox' AND NOT(public.has_role(_user_id,'admin') OR public.has_role(_user_id,'super_admin')) THEN RAISE EXCEPTION 'Sandbox is staff only'; END IF;
SELECT * INTO s FROM public.commission_settings LIMIT 1;
SELECT * INTO p FROM public.profiles WHERE id=_user_id;
IF p.id IS NULL OR COALESCE(p.is_blocked,false) THEN RAISE EXCEPTION 'Account unavailable'; END IF;
IF p.kyc_status IS NULL OR p.kyc_status NOT IN ('tier1','tier2') THEN RAISE EXCEPTION 'Identity verification required'; END IF;
IF _kind NOT IN ('fiat','crypto') OR _amount IS NULL OR _amount<COALESCE(s.min_withdrawal_amount,5) OR _amount>COALESCE(s.deposit_max_amount,50000) OR _payout_amount IS NULL OR _payout_amount<=0 OR _payout_rate IS NULL OR _payout_rate<=0 THEN RAISE EXCEPTION 'Invalid withdrawal amount'; END IF;
IF EXISTS(SELECT 1 FROM public.creation_fee_escrows WHERE user_id=_user_id AND status='held') THEN RAISE EXCEPTION 'Complete your pending market before withdrawing'; END IF;
IF EXISTS(SELECT 1 FROM public.balance_debts WHERE user_id=_user_id AND status<>'settled' AND amount>COALESCE(settled_amount,0)) THEN RAISE EXCEPTION 'Outstanding fees must be settled first'; END IF;
SELECT * INTO sec FROM public.user_security_settings WHERE user_id=_user_id;
IF ((sec.pin_enabled AND sec.require_pin_withdrawal) OR (sec.totp_enabled AND sec.require_totp_withdrawal)) AND (sec.last_verified_at IS NULL OR sec.last_verified_at<now()-interval '5 minutes') THEN RAISE EXCEPTION 'Security verification required'; END IF;
IF EXISTS(SELECT 1 FROM public.boundlesspay_transfers WHERE user_id=_user_id AND environment=_environment AND created_at>now()-make_interval(mins=>COALESCE(s.withdrawal_cooldown_minutes,5))) OR (_environment='live' AND EXISTS(SELECT 1 FROM public.withdrawal_requests WHERE user_id=_user_id AND created_at>now()-make_interval(mins=>COALESCE(s.withdrawal_cooldown_minutes,5)))) THEN RAISE EXCEPTION 'Withdrawal cooldown active'; END IF;
IF _environment='live' THEN
SELECT COALESCE(sum(amount),0) INTO dep FROM public.transactions WHERE user_id=_user_id AND type='deposit' AND status='confirmed';
SELECT COALESCE(sum(amount),0) INTO used FROM public.transactions WHERE user_id=_user_id AND type='withdrawal' AND status IN ('confirmed','pending','processing');
SELECT COALESCE(sum(amount),0) INTO daily FROM public.transactions WHERE user_id=_user_id AND type='withdrawal' AND status IN ('confirmed','pending','processing') AND created_at>now()-interval '24 hours';
IF dep<=0 THEN RAISE EXCEPTION 'A confirmed deposit is required'; END IF;
IF COALESCE(s.withdrawal_limit_enabled,true) AND _amount>GREATEST(0,COALESCE(s.withdrawal_multiplier,2)*dep-used) THEN RAISE EXCEPTION 'Withdrawal exceeds eligible limit'; END IF;
IF (SELECT count(*) FROM public.withdrawal_requests WHERE user_id=_user_id AND created_at>now()-interval '24 hours')>=COALESCE(s.max_daily_withdrawals,5) THEN RAISE EXCEPTION 'Daily withdrawal count reached'; END IF;
ELSE
SELECT COALESCE(sum(amount_usd),0) INTO daily FROM public.boundlesspay_transfers WHERE user_id=_user_id AND environment='sandbox' AND status<>'failed' AND created_at>now()-interval '24 hours';
IF (SELECT count(*) FROM public.boundlesspay_transfers WHERE user_id=_user_id AND environment='sandbox' AND created_at>now()-interval '24 hours')>=COALESCE(s.max_daily_withdrawals,5) THEN RAISE EXCEPTION 'Daily withdrawal count reached'; END IF;
END IF;
IF daily+_amount>(CASE WHEN p.kyc_status='tier2' THEN COALESCE(s.kyc_tier2_daily_limit,50000) ELSE COALESCE(s.kyc_tier1_daily_limit,500) END) THEN RAISE EXCEPTION 'Daily KYC limit reached'; END IF;
fee:=round(_amount*COALESCE(s.withdrawal_fee_percent,1)/100,2);
IF fee<0 OR fee>=_amount THEN RAISE EXCEPTION 'Invalid withdrawal fee'; END IF;
IF _environment='sandbox' THEN
UPDATE public.boundlesspay_test_balances SET amount=amount-_amount,updated_at=now() WHERE user_id=_user_id AND amount>=_amount;
IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient test balance'; END IF;
ELSE
r:=public.adjust_balance_logged(_user_id,-_amount,0,0,'boundlesspay-withdraw:'||_idempotency_key,'boundlesspay','Withdrawal reservation',NULL);
IF NOT COALESCE((r->>'success')::boolean,false) THEN RAISE EXCEPTION 'Insufficient balance'; END IF;
INSERT INTO public.withdrawal_requests(user_id,amount,wallet_address,crypto_currency,status,idempotency_key) VALUES(_user_id,_amount,COALESCE(_request_payload->>'address',(_request_payload->>'bank_code')||':'||(_request_payload->>'account_number')),CASE WHEN _kind='fiat' THEN 'NGN' ELSE 'usdtbsc' END,'pending','boundlesspay:'||_user_id::text||':'||_idempotency_key) RETURNING id INTO wd;
INSERT INTO public.transactions(user_id,type,amount,status,payment_provider,withdrawal_request_id,gross_amount_usd,net_amount_usd) VALUES(_user_id,'withdrawal',_amount,'pending','boundlesspay',wd,_amount,_amount-fee) RETURNING id INTO tx;
END IF;
INSERT INTO public.boundlesspay_transfers(user_id,environment,kind,idempotency_key,amount_usd,fee_usd,payout_amount,payout_rate,request_payload,withdrawal_request_id,transaction_id) VALUES(_user_id,_environment,_kind,_idempotency_key,_amount,fee,_payout_amount,_payout_rate,_request_payload,wd,tx) RETURNING * INTO tr;
RETURN to_jsonb(tr)||jsonb_build_object('is_new',true);
END $$;
REVOKE ALL ON FUNCTION public.boundlesspay_reserve_withdrawal(uuid,text,text,numeric,numeric,numeric,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boundlesspay_reserve_withdrawal(uuid,text,text,numeric,numeric,numeric,text,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.boundlesspay_finish_withdrawal(_transfer_id uuid,_status text,_external_id text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.boundlesspay_transfers; r jsonb;
BEGIN
IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
IF _status NOT IN ('processing','unknown','completed','failed') THEN RAISE EXCEPTION 'Invalid transfer state'; END IF;
SELECT * INTO t FROM public.boundlesspay_transfers WHERE id=_transfer_id FOR UPDATE;
IF NOT FOUND THEN RAISE EXCEPTION 'Transfer not found'; END IF;
IF t.status IN ('completed','failed') THEN RETURN to_jsonb(t); END IF;
IF t.external_id IS NOT NULL AND _external_id IS NOT NULL AND t.external_id<>_external_id THEN RAISE EXCEPTION 'Transfer identity mismatch'; END IF;
IF _status='completed' AND COALESCE(_external_id,t.external_id) IS NULL THEN RAISE EXCEPTION 'Verified payout required'; END IF;
IF _status='failed' THEN
IF t.environment='sandbox' THEN UPDATE public.boundlesspay_test_balances SET amount=amount+t.amount_usd,updated_at=now() WHERE user_id=t.user_id;
ELSE
r:=public.adjust_balance_logged(t.user_id,t.amount_usd,0,0,'boundlesspay-refund:'||t.id::text,'boundlesspay','Verified withdrawal failure',NULL);
IF NOT COALESCE((r->>'success')::boolean,false) THEN RAISE EXCEPTION 'Refund failed'; END IF;
END IF;
ELSIF _status='completed' AND t.environment='live' AND t.fee_usd>0 THEN PERFORM public.adjust_platform_pool(t.fee_usd);
END IF;
UPDATE public.boundlesspay_transfers SET status=_status,external_id=COALESCE(_external_id,external_id),updated_at=now() WHERE id=t.id RETURNING * INTO t;
IF t.environment='live' THEN
UPDATE public.withdrawal_requests SET status=CASE WHEN _status='completed' THEN 'completed' WHEN _status='failed' THEN 'rejected' ELSE 'pending' END,nowpayments_id=t.external_id,updated_at=now() WHERE id=t.withdrawal_request_id;
UPDATE public.transactions SET status=CASE WHEN _status='completed' THEN 'confirmed' WHEN _status='failed' THEN 'failed' ELSE 'pending' END,nowpayments_payment_id=t.external_id WHERE id=t.transaction_id;
END IF;
RETURN to_jsonb(t);
END $$;
REVOKE ALL ON FUNCTION public.boundlesspay_finish_withdrawal(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boundlesspay_finish_withdrawal(uuid,text,text) TO service_role;