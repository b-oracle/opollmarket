REVOKE ALL ON public.boundlesspay_webhook_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.boundlesspay_webhook_deliveries TO authenticated;
GRANT ALL ON public.boundlesspay_webhook_deliveries TO service_role;