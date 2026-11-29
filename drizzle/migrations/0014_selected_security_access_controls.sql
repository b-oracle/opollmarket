ALTER POLICY "Admin roles can insert audit logs" ON public.audit_logs WITH CHECK (actor_id = auth.uid() AND (public.has_role(auth.uid(),'super_admin') OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'moderator')));
REVOKE EXECUTE ON FUNCTION public.adjust_platform_pool(numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_platform_pool(numeric) TO service_role;
CREATE OR REPLACE FUNCTION public.guard_dm_request_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE initiator uuid;
BEGIN
IF auth.role()='authenticated' THEN
 IF NEW.user_a IS DISTINCT FROM OLD.user_a OR NEW.user_b IS DISTINCT FROM OLD.user_b OR NEW.initiated_by IS DISTINCT FROM OLD.initiated_by THEN RAISE EXCEPTION 'Conversation participants cannot be changed' USING ERRCODE='42501'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status THEN
  initiator:=OLD.initiated_by;
  IF initiator IS NULL THEN SELECT sender_id INTO initiator FROM public.dm_messages WHERE conversation_id=OLD.id ORDER BY created_at LIMIT 1; END IF;
  IF OLD.status<>'pending' OR NEW.status NOT IN ('active','rejected') OR initiator IS NULL OR auth.uid()=initiator OR auth.uid() NOT IN (OLD.user_a,OLD.user_b) THEN RAISE EXCEPTION 'Only the recipient may respond to a message request' USING ERRCODE='42501'; END IF;
 END IF;
END IF;
RETURN NEW;
END $$;
CREATE TRIGGER guard_dm_request_transition BEFORE UPDATE ON public.dm_conversations FOR EACH ROW EXECUTE FUNCTION public.guard_dm_request_transition();
CREATE OR REPLACE FUNCTION public.guard_support_staff_flag() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
IF auth.role()='authenticated' THEN
 IF TG_OP='INSERT' THEN
  NEW.is_staff:=public.has_role(auth.uid(),'support') OR public.has_role(auth.uid(),'moderator') OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'super_admin');
 ELSIF NEW.is_staff IS DISTINCT FROM OLD.is_staff THEN RAISE EXCEPTION 'Staff identity cannot be changed' USING ERRCODE='42501'; END IF;
END IF;
RETURN NEW;
END $$;
CREATE TRIGGER guard_support_staff_flag BEFORE INSERT OR UPDATE ON public.support_messages FOR EACH ROW EXECUTE FUNCTION public.guard_support_staff_flag();
CREATE OR REPLACE FUNCTION public.admin_get_profiles_with_email(_ids uuid[]) RETURNS TABLE(id uuid,display_name text,username text,email text,avatar_url text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE staff boolean;
BEGIN
staff:=public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'super_admin') OR public.has_role(auth.uid(),'moderator') OR public.has_role(auth.uid(),'support');
IF auth.uid() IS NULL OR NOT (staff OR public.has_role(auth.uid(),'business')) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
RETURN QUERY SELECT p.id,p.display_name,p.username,p.email,p.avatar_url FROM public.profiles p WHERE p.id=ANY(_ids) AND (staff OR EXISTS (SELECT 1 FROM public.transactions t JOIN public.markets m ON m.id=t.market_id JOIN public.api_keys k ON k.id=m.api_key_id WHERE t.user_id=p.id AND t.type='buy' AND t.status='confirmed' AND k.owner_id=auth.uid()));
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_get_profiles_with_email(uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_get_profiles_with_email(uuid[]) TO authenticated,service_role;