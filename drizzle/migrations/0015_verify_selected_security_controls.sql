-- Runs against PostgreSQL through the migration tool; uses only temporary fixtures.
CREATE TEMP TABLE security_dm (LIKE public.dm_conversations INCLUDING DEFAULTS);
CREATE TRIGGER test_dm_guard BEFORE UPDATE ON security_dm FOR EACH ROW EXECUTE FUNCTION public.guard_dm_request_transition();
CREATE TEMP TABLE security_support (LIKE public.support_messages INCLUDING DEFAULTS);
CREATE TRIGGER test_support_guard BEFORE INSERT OR UPDATE ON security_support FOR EACH ROW EXECUTE FUNCTION public.guard_support_staff_flag();
DO $$
DECLARE sender uuid:=gen_random_uuid(); recipient uuid:=gen_random_uuid(); conversation uuid:=gen_random_uuid(); message uuid:=gen_random_uuid(); denied boolean:=false; signature text;
BEGIN
PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',sender,'role','authenticated')::text,true);
INSERT INTO security_dm(id,user_a,user_b,initiated_by,status) VALUES(conversation,sender,recipient,sender,'pending');
BEGIN UPDATE security_dm SET status='active' WHERE id=conversation; EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
IF NOT denied THEN RAISE EXCEPTION 'Sender could approve their own request'; END IF;
denied:=false;
BEGIN UPDATE security_dm SET initiated_by=recipient WHERE id=conversation; EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
IF NOT denied THEN RAISE EXCEPTION 'Sender could replace the initiator'; END IF;
PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',recipient,'role','authenticated')::text,true);
UPDATE security_dm SET status='active' WHERE id=conversation;
IF NOT EXISTS(SELECT 1 FROM security_dm WHERE id=conversation AND status='active') THEN RAISE EXCEPTION 'Recipient acceptance failed'; END IF;
INSERT INTO security_support(id,ticket_id,user_id,content,is_staff) VALUES(message,gen_random_uuid(),recipient,'Security fixture',true);
IF EXISTS(SELECT 1 FROM security_support WHERE id=message AND is_staff) THEN RAISE EXCEPTION 'User could impersonate support'; END IF;
denied:=false;
BEGIN UPDATE security_support SET is_staff=true WHERE id=message; EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
IF NOT denied THEN RAISE EXCEPTION 'User could change staff identity'; END IF;
FOREACH signature IN ARRAY ARRAY['public.claim_withdrawal_for_processing(uuid,text)','public.cancel_market_atomic(uuid)','public.claim_market_for_resolution(uuid)','public.add_market_liquidity(uuid,uuid,numeric)','public.adjust_platform_pool(numeric)','public._cron_edge_headers()'] LOOP
 IF has_function_privilege('anon',signature,'EXECUTE') OR has_function_privilege('authenticated',signature,'EXECUTE') THEN RAISE EXCEPTION 'Unsafe caller can execute %',signature; END IF;
 IF NOT has_function_privilege('service_role',signature,'EXECUTE') THEN RAISE EXCEPTION 'Service cannot execute %',signature; END IF;
END LOOP;
PERFORM set_config('request.jwt.claims','{}',true);
END $$;
-- Temporary fixtures are discarded when the migration connection closes.
