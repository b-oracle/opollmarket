import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
export function useBoundlessPay() {
  const { user, isAdmin, isSuperAdmin } = useAuth();
  const query = useQuery({ queryKey: ["boundlesspay-config"], enabled: !!user, staleTime: 30000, queryFn: async () => {
    const { data, error } = await supabase.from("boundlesspay_config").select("*").eq("id", true).single();
    if (error) throw error;
    return data;
  } });
  const c = query.data;
  const active = !!c && (c.environment === "sandbox" ? isAdmin || isSuperAdmin : c.connection_verified && c.webhook_verified && c.sandbox_verified);
  return { ...query, config: c, cryptoDeposit: active && !!c?.crypto_deposit, fiatDeposit: active && !!c?.fiat_deposit, cryptoWithdrawal: active && !!c?.crypto_withdrawal, fiatWithdrawal: active && !!c?.fiat_withdrawal };
}