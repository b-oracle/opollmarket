CREATE OR REPLACE FUNCTION public.guard_profile_privileged_fields()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  -- SECURITY DEFINER makes current_user the owner, so read the caller's API role from the request JWT.
  IF COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF NEW.verification_level IS DISTINCT FROM OLD.verification_level
     OR NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
     OR NEW.blocked_at IS DISTINCT FROM OLD.blocked_at
     OR NEW.block_reason IS DISTINCT FROM OLD.block_reason
     OR NEW.unlimited_markets IS DISTINCT FROM OLD.unlimited_markets
     OR NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'Not allowed to change protected profile fields' USING ERRCODE = '42501';
  END IF;
  IF NEW.kyc_status IS DISTINCT FROM OLD.kyc_status THEN
    IF NOT (NEW.kyc_status = 'pending' AND OLD.kyc_status IN ('none', 'rejected')) THEN
      RAISE EXCEPTION 'Not allowed to change verification status' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_api_key_rate_limit()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon') THEN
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
$function$;

DROP POLICY IF EXISTS "Users can insert own kyc submissions" ON public.kyc_submissions;
CREATE POLICY "Users can insert own kyc submissions"
  ON public.kyc_submissions FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND status = 'pending'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND admin_note IS NULL
  );

CREATE TABLE public.signup_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  ip text,
  country text,
  source text NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by uuid,
  used_email text
);
CREATE INDEX signup_tickets_ip_created_idx ON public.signup_tickets (ip, created_at DESC);
GRANT ALL ON public.signup_tickets TO service_role;
ALTER TABLE public.signup_tickets ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.signup_tickets IS 'Service-only one-time sign-up passes issued after a Nigerian IP check; no client policies by design.';

CREATE OR REPLACE FUNCTION public.enforce_signup_region()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_ticket text;
  v_id uuid;
BEGIN
  -- Google sign-ups are checked after sign-in by the app; email/password sign-ups need a server-issued pass.
  IF COALESCE(NEW.raw_app_meta_data->>'provider', 'email') <> 'email' THEN
    RETURN NEW;
  END IF;
  v_ticket := NULLIF(NEW.raw_user_meta_data->>'signup_ticket', '');
  IF v_ticket IS NOT NULL THEN
    UPDATE public.signup_tickets
       SET used_at = now(), used_by = NEW.id, used_email = lower(NEW.email)
     WHERE token_hash = encode(extensions.digest(v_ticket, 'sha256'), 'hex')
       AND used_at IS NULL
       AND expires_at > now()
    RETURNING id INTO v_id;
  END IF;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'New accounts can only be created from Nigeria' USING ERRCODE = '42501';
  END IF;
  NEW.raw_user_meta_data := NEW.raw_user_meta_data - 'signup_ticket';
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_signup_region() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_signup_region ON auth.users;
CREATE TRIGGER enforce_signup_region BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_signup_region();