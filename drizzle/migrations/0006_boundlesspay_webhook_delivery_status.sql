CREATE TABLE public.boundlesspay_webhook_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 created_at timestamptz NOT NULL DEFAULT now(),
 environment text CHECK (environment IN ('live', 'sandbox')),
 event_id text,
 event_type text,
 signature_valid boolean NOT NULL DEFAULT false,
 event_verified boolean NOT NULL DEFAULT false,
 response_status integer NOT NULL CHECK (response_status BETWEEN 100 AND 599),
 result text NOT NULL,
 message text NOT NULL
);
GRANT SELECT ON public.boundlesspay_webhook_deliveries TO authenticated;
GRANT ALL ON public.boundlesspay_webhook_deliveries TO service_role;
ALTER TABLE public.boundlesspay_webhook_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read payment webhook deliveries" ON public.boundlesspay_webhook_deliveries FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'::public.app_role) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE INDEX boundlesspay_webhook_deliveries_latest ON public.boundlesspay_webhook_deliveries (created_at DESC);
CREATE OR REPLACE FUNCTION public.boundlesspay_record_webhook_delivery(_environment text, _event_id text, _event_type text, _signature_valid boolean, _event_verified boolean, _response_status integer, _result text, _message text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _id uuid;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Payment service access required'; END IF;
 INSERT INTO public.boundlesspay_webhook_deliveries(environment,event_id,event_type,signature_valid,event_verified,response_status,result,message)
 VALUES (_environment,left(_event_id,200),left(_event_type,100),_signature_valid,_event_verified,_response_status,left(_result,50),left(_message,500)) RETURNING id INTO _id;
 IF _signature_valid AND _event_verified AND _environment IS NOT NULL THEN
 UPDATE public.boundlesspay_config SET webhook_verified = true, updated_at = now() WHERE id = true AND environment = _environment;
 END IF;
 RETURN _id;
END $$;
REVOKE ALL ON FUNCTION public.boundlesspay_record_webhook_delivery(text,text,text,boolean,boolean,integer,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.boundlesspay_record_webhook_delivery(text,text,text,boolean,boolean,integer,text,text) TO service_role;