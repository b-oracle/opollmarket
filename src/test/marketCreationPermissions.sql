-- Live permission regression checks; each returned value must be true.
SELECT
  NOT has_function_privilege('authenticated', 'public.create_market_atomic(jsonb,text[],uuid)', 'EXECUTE') AS uncharged_user_creation_denied,
  has_function_privilege('authenticated', 'public.finalize_market_creation_atomic(jsonb,text[],uuid,numeric,numeric,numeric,numeric,numeric,text,integer,numeric,uuid)', 'EXECUTE') AS paid_user_finalization_preserved,
  (SELECT with_check LIKE '%status = ''draft''%' AND with_check LIKE '%creator_wallet = (auth.uid())::text%'
   FROM pg_policies WHERE schemaname='public' AND tablename='markets' AND policyname='Authenticated users can create markets') AS owned_drafts_required;