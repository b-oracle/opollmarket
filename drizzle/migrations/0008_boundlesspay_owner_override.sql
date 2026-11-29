ALTER TABLE public.boundlesspay_config ADD COLUMN IF NOT EXISTS sandbox_override_by uuid, ADD COLUMN IF NOT EXISTS sandbox_override_at timestamptz;
CREATE OR REPLACE FUNCTION public.boundlesspay_owner_override_sandbox()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$
DECLARE c public.boundlesspay_config;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'super_admin') THEN RAISE EXCEPTION 'Super admin role required'; END IF;
  SELECT * INTO c FROM public.boundlesspay_config WHERE id FOR UPDATE;
  IF c.environment<>'live' OR NOT c.connection_verified OR NOT c.webhook_verified THEN RAISE EXCEPTION 'Live connection and signed webhook must be verified first'; END IF;
  UPDATE public.boundlesspay_config SET sandbox_verified=true, sandbox_override_by=auth.uid(), sandbox_override_at=now(), updated_at=now() WHERE id;
END $$;
REVOKE ALL ON FUNCTION public.boundlesspay_owner_override_sandbox() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.boundlesspay_owner_override_sandbox() TO authenticated;