CREATE OR REPLACE FUNCTION public.email_domain_is_blocked(_email text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public AS $$ SELECT EXISTS (SELECT 1 FROM unnest(ARRAY['10mail.org','10mail.xyz','anonbox.net','any.pink','arcadehearth.com','boundlesspay.com','bwmyga.com','chapsmail.com','doordashsteals.com','dropjar.com','dropmail.me','emalupe.com','emlhub.com','emlpro.com','euploading.com','example.com','example.invalid','fexbox.org','fexpost.com','fextemp.com','fldubai.com','freeml.net','guerrillamailblock.com','harakirimail.com','inboxbear.com','mail2me.co','mailbox.in.ua','mailpwr.com','mailsac.com','mailto.plus','mailtowin.com','marchslurp.com','maximail.vip','mechanicspedia.com','merepost.com','pickmail.org','pickmemail.com','proton.me','replyloop.com','robot-mail.com','rover.info','spymail.one','temptami.com','tupmail.com','vomoto.com']) d WHERE lower(split_part(trim(_email),'@',2))=d OR lower(split_part(trim(_email),'@',2)) LIKE '%.'||d) $$;
CREATE OR REPLACE FUNCTION public.enforce_signup_email_domain() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN IF public.email_domain_is_blocked(NEW.email) THEN RAISE EXCEPTION 'This email domain is not permitted for registration' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER enforce_signup_email_domain BEFORE INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.enforce_signup_email_domain();
CREATE OR REPLACE FUNCTION public.finalize_manual_withdrawal(_withdrawal_id uuid,_action text,_actor_id uuid,_note text,_tx_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE w public.withdrawal_requests; t public.transactions; r jsonb; fee numeric;
BEGIN
IF auth.role() IS DISTINCT FROM 'service_role' OR NOT public.has_role(_actor_id,'super_admin') THEN RAISE EXCEPTION 'Super admin required'; END IF;
IF _action NOT IN ('approve','reject') THEN RAISE EXCEPTION 'Invalid action'; END IF;
SELECT * INTO w FROM public.withdrawal_requests WHERE id=_withdrawal_id FOR UPDATE;
IF NOT FOUND OR w.status NOT IN ('pending','processing') THEN RAISE EXCEPTION 'Withdrawal already processed or missing'; END IF;
IF EXISTS(SELECT 1 FROM public.boundlesspay_transfers WHERE withdrawal_request_id=w.id) THEN RAISE EXCEPTION 'Use BoundlessPay reconciliation for this withdrawal'; END IF;
SELECT * INTO t FROM public.transactions WHERE withdrawal_request_id=w.id AND user_id=w.user_id AND type='withdrawal' AND amount=w.amount AND status='pending' FOR UPDATE;
IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.balance_ledger WHERE user_id=w.user_id AND success AND delta_main=-w.amount AND created_at BETWEEN w.created_at-interval '1 second' AND t.created_at+interval '1 second') THEN RAISE EXCEPTION 'No matching balance debit; approval and refund blocked'; END IF;
IF _action='reject' AND (COALESCE(t.payment_provider,'manual')<>'manual' OR t.nowpayments_payment_id IS NOT NULL OR w.nowpayments_id IS NOT NULL) THEN RAISE EXCEPTION 'Provider failure must be verified before refunding an automated payout'; END IF;
IF _action='approve' AND NULLIF(trim(_tx_hash),'') IS NULL THEN RAISE EXCEPTION 'Payment proof required'; END IF;
IF _action='reject' THEN
r:=public.adjust_balance_logged(w.user_id,w.amount,0,0,'withdrawal-refund:'||w.id::text,'manual-withdrawal','Verified reserved funds refund',_actor_id);
IF NOT COALESCE((r->>'success')::boolean,false) THEN RAISE EXCEPTION 'Refund failed'; END IF;
ELSE
SELECT withdrawal_fee_percent INTO fee FROM public.commission_settings LIMIT 1;
IF COALESCE(fee,0)>0 THEN PERFORM public.adjust_platform_pool(w.amount*fee/100); END IF;
END IF;
UPDATE public.withdrawal_requests SET status=CASE WHEN _action='approve' THEN 'completed' ELSE 'rejected' END,admin_note=_note,tx_hash=_tx_hash,updated_at=now() WHERE id=w.id;
UPDATE public.transactions SET status=CASE WHEN _action='approve' THEN 'confirmed' ELSE 'failed' END,tx_hash=_tx_hash WHERE id=t.id;
RETURN jsonb_build_object('success',true,'user_id',w.user_id,'amount',w.amount);
END $$;
REVOKE ALL ON FUNCTION public.finalize_manual_withdrawal(uuid,text,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_manual_withdrawal(uuid,text,uuid,text,text) TO service_role;