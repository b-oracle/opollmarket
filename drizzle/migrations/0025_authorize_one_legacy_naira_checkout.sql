CREATE OR REPLACE FUNCTION public.guard_deposit_currency_floor() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
IF TG_TABLE_NAME='bsc_deposit_events' THEN
 IF NEW.status='credited' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'credited') AND NOT public.deposit_minimum_met(NEW.amount_usd,'USD') THEN RAISE EXCEPTION 'Minimum deposit is $2'; END IF;
ELSE
 IF NOT public.deposit_minimum_met(NEW.amount_original,NEW.currency) THEN
  IF NOT (auth.role() = 'service_role' AND NEW.environment='live' AND NEW.resource_id='checkout:chk_c5f9b35a359743e613754659' AND NEW.user_id='5ce4daab-7026-4059-87e5-aef29fd7e8a4'::uuid AND NEW.amount_original=1000 AND NEW.currency='NGN' AND EXISTS(SELECT 1 FROM public.boundlesspay_checkouts c WHERE c.id='d968a026-a161-4e69-aef5-bf719dd276c0'::uuid AND c.environment=NEW.environment AND 'checkout:'||c.session_id=NEW.resource_id AND c.user_id=NEW.user_id AND c.amount=NEW.amount_original AND c.currency=NEW.currency AND c.reference='OPOLL-F50C9232DF8D4C79B479' AND c.method='bank_transfer' AND c.created_at='2026-11-30 20:11:46.734774+00'::timestamptz)) THEN
   RAISE EXCEPTION 'Deposit below currency minimum: NGN 2000 or USD 2';
  END IF;
 END IF;
END IF;
RETURN NEW;
END $function$;
COMMENT ON FUNCTION public.guard_deposit_currency_floor() IS 'Currency floors remain mandatory except owner-authorized pre-rule NGN 1000 checkout OPOLL-F50C9232DF8D4C79B479; exact original checkout identity and service role required; original atomic credit dedupe retained.';