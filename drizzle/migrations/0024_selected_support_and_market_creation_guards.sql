CREATE OR REPLACE FUNCTION public.guard_support_staff_flag() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE caller_staff boolean;
BEGIN
 IF COALESCE(auth.role(),'') IN ('authenticated','anon') THEN
  caller_staff := public.has_role(auth.uid(),'support') OR public.has_role(auth.uid(),'moderator') OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'super_admin');
  IF TG_OP='INSERT' THEN
   IF NEW.user_id IS DISTINCT FROM auth.uid() OR NEW.is_ai OR (NEW.is_staff AND NOT caller_staff) THEN RAISE EXCEPTION 'Message author cannot be impersonated' USING ERRCODE='42501'; END IF;
   NEW.is_staff := caller_staff;
   NEW.is_ai := false;
  ELSE
   IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id OR NEW.is_staff IS DISTINCT FROM OLD.is_staff OR NEW.is_ai IS DISTINCT FROM OLD.is_ai THEN RAISE EXCEPTION 'Message author cannot be changed' USING ERRCODE='42501'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_support_staff_flag() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER support_message_verified_author BEFORE INSERT OR UPDATE ON public.support_messages FOR EACH ROW EXECUTE FUNCTION public.guard_support_staff_flag();
ALTER POLICY "Users can send support messages" ON public.support_messages WITH CHECK (user_id=auth.uid() AND NOT is_ai AND (NOT is_staff OR public.has_role(auth.uid(),'support') OR public.has_role(auth.uid(),'moderator') OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'super_admin')) AND EXISTS (SELECT 1 FROM public.support_tickets t WHERE t.id=support_messages.ticket_id AND (t.user_id=auth.uid() OR public.has_role(auth.uid(),'support') OR public.has_role(auth.uid(),'moderator') OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'super_admin'))));
ALTER POLICY "Authenticated users can create markets" ON public.markets WITH CHECK (creator_wallet=auth.uid()::text AND (status='draft' OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'super_admin')));
REVOKE EXECUTE ON FUNCTION public.create_market_atomic(jsonb,text[],uuid) FROM PUBLIC,anon,authenticated;
COMMENT ON FUNCTION public.create_market_atomic(jsonb,text[],uuid) IS 'Legacy service-only creation helper. User publishing must use finalize_market_creation_atomic to charge and finalize atomically.';