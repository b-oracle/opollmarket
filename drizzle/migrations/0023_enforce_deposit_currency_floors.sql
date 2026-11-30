CREATE OR REPLACE FUNCTION public.deposit_minimum_met(_amount numeric, _currency text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public AS $$ SELECT COALESCE(_amount >= CASE WHEN _currency='NGN' THEN 2000::numeric ELSE 2::numeric END, false) $$;
REVOKE ALL ON FUNCTION public.deposit_minimum_met(numeric,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.deposit_minimum_met(numeric,text) TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.guard_deposit_currency_floor() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$ BEGIN
IF TG_TABLE_NAME='bsc_deposit_events' THEN
 IF NEW.status='credited' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'credited') AND NOT public.deposit_minimum_met(NEW.amount_usd,'USD') THEN RAISE EXCEPTION 'Minimum deposit is $2'; END IF;
ELSE
 IF NOT public.deposit_minimum_met(NEW.amount_original,NEW.currency) THEN RAISE EXCEPTION 'Deposit below currency minimum: NGN 2000 or USD 2'; END IF;
END IF;
RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_deposit_currency_floor() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER enforce_bsc_deposit_floor BEFORE INSERT OR UPDATE OF status ON public.bsc_deposit_events FOR EACH ROW EXECUTE FUNCTION public.guard_deposit_currency_floor();
CREATE TRIGGER enforce_boundlesspay_deposit_floor BEFORE INSERT ON public.boundlesspay_events FOR EACH ROW EXECUTE FUNCTION public.guard_deposit_currency_floor();
ALTER TABLE public.commission_settings ADD CONSTRAINT deposit_minimum_usd_floor CHECK (deposit_min_amount >= 2);