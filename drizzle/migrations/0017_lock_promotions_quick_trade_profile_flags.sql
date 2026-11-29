DROP POLICY IF EXISTS "Authenticated users can create boosts" ON public.market_boosts;
DROP POLICY IF EXISTS "Users can create own broadcasts" ON public.market_broadcasts;
DROP POLICY IF EXISTS "Users insert own space broadcasts" ON public.space_broadcasts;
DROP POLICY IF EXISTS "Users can insert own quick bets" ON public.quick_bets;
REVOKE INSERT ON public.market_boosts, public.market_broadcasts, public.space_broadcasts, public.quick_bets FROM anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.create_quick_round(text, integer, numeric, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_quick_round(text, integer, numeric, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_profile_privileged_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF NEW.verification_level IS DISTINCT FROM OLD.verification_level
     OR NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
     OR NEW.blocked_at IS DISTINCT FROM OLD.blocked_at
     OR NEW.block_reason IS DISTINCT FROM OLD.block_reason
     OR NEW.unlimited_markets IS DISTINCT FROM OLD.unlimited_markets THEN
    RAISE EXCEPTION 'Not allowed to change protected profile fields' USING ERRCODE = '42501';
  END IF;
  IF NEW.kyc_status IS DISTINCT FROM OLD.kyc_status THEN
    IF NOT (NEW.kyc_status = 'pending' AND OLD.kyc_status IN ('none', 'rejected')) THEN
      RAISE EXCEPTION 'Not allowed to change verification status' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_profile_privileged_fields() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_profile_privileged_fields ON public.profiles;
CREATE TRIGGER trg_guard_profile_privileged_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileged_fields();

CREATE OR REPLACE FUNCTION public.guard_api_key_rate_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.rate_limit_per_min := 60;
  ELSIF NEW.rate_limit_per_min IS DISTINCT FROM OLD.rate_limit_per_min THEN
    RAISE EXCEPTION 'Request limits can only be changed by OPoll staff' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_api_key_rate_limit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_api_key_rate_limit ON public.api_keys;
CREATE TRIGGER trg_guard_api_key_rate_limit
  BEFORE INSERT OR UPDATE ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION public.guard_api_key_rate_limit();

CREATE OR REPLACE FUNCTION public.count_visible_live_spaces(_user_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN auth.uid() IS NULL OR auth.uid() <> _user_id THEN 0 ELSE (
    SELECT COUNT(*)::integer FROM spaces s
    WHERE s.status = 'live'
      AND (
        s.host_id = _user_id
        OR (
          (COALESCE(s.is_private, false) = false
            OR EXISTS (SELECT 1 FROM space_invites i WHERE i.space_id = s.id AND i.invitee_id = _user_id))
          AND EXISTS (
            SELECT 1 FROM follows f
            WHERE (f.follower_id = _user_id AND f.following_id = s.host_id)
               OR (f.follower_id = s.host_id AND f.following_id = _user_id)
          )
        )
      )
  ) END;
$$;
REVOKE EXECUTE ON FUNCTION public.count_visible_live_spaces(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.count_visible_live_spaces(uuid) TO authenticated, service_role;