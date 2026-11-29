CREATE OR REPLACE FUNCTION public.get_admin_user_stats()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin')
    OR public.has_role(auth.uid(), 'moderator') OR public.has_role(auth.uid(), 'support')
  ) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT jsonb_build_object(
    'total_users', (SELECT COUNT(*) FROM public.profiles),
    'total_balance', COALESCE((SELECT SUM(amount) FROM public.balances), 0),
    'total_deposits', COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'deposit' AND status = 'confirmed'), 0),
    'total_withdrawals', COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'withdrawal' AND status = 'confirmed'), 0),
    'total_earnings',
      COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'payout' AND status = 'confirmed'), 0)
      + COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'refund' AND status = 'confirmed'), 0)
      + COALESCE((SELECT SUM(payout) FROM public.quick_bets WHERE status = 'won'), 0)
      + COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'qt_one_sided_bonus' AND status = 'confirmed'), 0)
      + COALESCE((SELECT SUM(commission_amount) FROM public.copy_trade_earnings), 0)
      + COALESCE((SELECT SUM(amount) FROM public.referral_rewards), 0),
    'total_losses',
      COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'buy' AND status = 'confirmed' AND market_id IS NOT NULL AND side IN ('yes', 'no')), 0)
      - COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'payout' AND status = 'confirmed'), 0)
      - COALESCE((SELECT SUM(amount) FROM public.transactions WHERE type = 'refund' AND status = 'confirmed'), 0)
      + COALESCE((SELECT SUM(amount) FROM public.quick_bets WHERE status = 'lost'), 0)
  ));
END;
$function$;
REVOKE ALL ON FUNCTION public.get_admin_user_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_user_stats() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_copy_trade_stats(_trader_id uuid)
 RETURNS TABLE(total_copiers bigint, total_revenue numeric)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT
    (SELECT COUNT(DISTINCT user_id) FROM public.copy_settings WHERE target_user_id = _trader_id AND auto_copy = true),
    COALESCE((SELECT SUM(commission_amount) FROM public.copy_trade_earnings WHERE trader_user_id = _trader_id), 0)
  WHERE auth.uid() IS NOT NULL AND (auth.uid() = _trader_id
    OR public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin'));
$function$;
REVOKE ALL ON FUNCTION public.get_copy_trade_stats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_copy_trade_stats(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.status_updates_force_created_at()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
AS $$
BEGIN
  IF COALESCE(auth.role(), '') IN ('authenticated', 'anon') THEN
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS status_updates_force_created_at ON public.status_updates;
CREATE TRIGGER status_updates_force_created_at BEFORE INSERT ON public.status_updates
  FOR EACH ROW EXECUTE FUNCTION public.status_updates_force_created_at();