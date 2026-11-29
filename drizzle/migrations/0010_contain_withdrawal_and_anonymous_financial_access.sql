DROP POLICY IF EXISTS "Users can insert own pending withdrawal requests" ON public.withdrawal_requests;
DROP POLICY IF EXISTS "Admins can update withdrawal requests" ON public.withdrawal_requests;
REVOKE INSERT, UPDATE, DELETE ON public.withdrawal_requests FROM anon, authenticated;
GRANT ALL ON public.withdrawal_requests TO service_role;
DO $$ DECLARE f record; BEGIN
FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype AND p.prosrc ~* '\m(insert|update|delete)\M' LOOP
EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f.signature);
EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.signature);
END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.claim_withdrawal_for_processing(uuid,text), public.claim_market_for_resolution(uuid), public.cancel_market_atomic(uuid), public.add_market_liquidity(uuid,uuid,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_withdrawal_for_processing(uuid,text), public.claim_market_for_resolution(uuid), public.cancel_market_atomic(uuid), public.add_market_liquidity(uuid,uuid,numeric) TO service_role;