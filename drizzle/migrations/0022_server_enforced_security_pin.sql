CREATE TABLE public.security_verified_sessions (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_verified_sessions_user_idx ON public.security_verified_sessions (user_id);
GRANT ALL ON public.security_verified_sessions TO service_role;
ALTER TABLE public.security_verified_sessions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.security_session_ok()
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _sid uuid;
  _s record;
BEGIN
  IF COALESCE(auth.role(), '') <> 'authenticated' OR _uid IS NULL THEN
    RETURN true;
  END IF;
  SELECT security_setup_complete, pin_enabled, totp_enabled, require_pin_login, require_totp_login
    INTO _s FROM public.user_security_settings WHERE user_id = _uid;
  IF NOT FOUND OR NOT COALESCE(_s.security_setup_complete, false) THEN
    RETURN false;
  END IF;
  IF NOT ((COALESCE(_s.pin_enabled,false) AND COALESCE(_s.require_pin_login,false))
       OR (COALESCE(_s.totp_enabled,false) AND COALESCE(_s.require_totp_login,false))) THEN
    RETURN true;
  END IF;
  BEGIN
    _sid := NULLIF(auth.jwt() ->> 'session_id', '')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF _sid IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.security_verified_sessions
    WHERE session_id = _sid AND user_id = _uid AND verified_at > now() - interval '24 hours'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.security_session_ok() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.security_session_ok() TO anon, authenticated, service_role;

-- Gate every Data API request from unverified signed-in sessions.
CREATE OR REPLACE FUNCTION public.security_pre_request()
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _path text := COALESCE(current_setting('request.path', true), '');
  _method text := upper(COALESCE(current_setting('request.method', true), 'GET'));
  _fn text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'authenticated' THEN RETURN; END IF;
  IF _path LIKE '/rpc/%' THEN
    _fn := split_part(substr(_path, 6), '?', 1);
    IF _fn = 'security_session_ok' THEN RETURN; END IF;
    IF _fn LIKE 'admin\_%' OR _fn IN ('get_my_full_profile','get_my_api_keys','get_copy_trade_stats',
         'get_user_referral_signups','get_user_profile_admin','get_admin_user_stats','bsc_user_24h_total_usd')
       OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public' AND p.proname = _fn AND p.provolatile = 'v') THEN
      IF NOT public.security_session_ok() THEN
        RAISE EXCEPTION 'Security verification required' USING ERRCODE = '42501',
          HINT = 'Enter your PIN or 2FA code to continue';
      END IF;
    END IF;
    RETURN;
  END IF;
  IF _method NOT IN ('GET','HEAD') AND NOT public.security_session_ok() THEN
    RAISE EXCEPTION 'Security verification required' USING ERRCODE = '42501',
      HINT = 'Enter your PIN or 2FA code to continue';
  END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION public.security_pre_request() TO anon, authenticated, service_role;

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.security_pre_request';
NOTIFY pgrst, 'reload config';

-- Private reads (also covers live updates) require a verified session.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['transactions','balances','balance_ledger','balance_debts','withdrawal_requests',
    'limit_orders','quick_bets','kyc_submissions','kyc_device_logs','dm_messages','dm_conversations','dm_calls',
    'notifications','boundlesspay_accounts','boundlesspay_checkouts','boundlesspay_transfers',
    'bsc_deposit_addresses','bsc_deposit_events','copy_settings','copy_trade_earnings','insurance_claims',
    'pending_copy_trades','api_keys','user_settings','support_tickets','support_messages','affiliate_earnings',
    'pending_commissions','referral_rewards','revenue_shares','telegram_users','whatsapp_users',
    'push_subscriptions','user_fcm_tokens','twitter_tokens','positions','bookmarks']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "Requires security verification" ON public.%I', t);
      EXECUTE format('CREATE POLICY "Requires security verification" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.security_session_ok())) WITH CHECK ((SELECT public.security_session_ok()))', t);
    END IF;
  END LOOP;
END $$;