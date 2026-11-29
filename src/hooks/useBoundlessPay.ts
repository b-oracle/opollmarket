import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { withdrawalProvider } from "@/lib/withdrawalProvider";
export function useBoundlessPay() {
  const { user, isAdmin, isSuperAdmin } = useAuth();
  const query = useQuery({ queryKey: ["boundlesspay-config"], enabled: !!user, staleTime: 30000, queryFn: async () => {
    const { data, error } = await supabase.from("boundlesspay_config").select("*").eq("id", true).single();
    if (error) throw error;
    return data;
  } });
  const c = query.data;
  const active = !!c && (c.environment === "sandbox" ? isAdmin || isSuperAdmin : c.connection_verified && c.webhook_verified && c.sandbox_verified);
  const cryptoWithdrawalProvider = withdrawalProvider(c, "crypto", isAdmin || isSuperAdmin, query.isError);
  const fiatWithdrawalProvider = withdrawalProvider(c, "fiat", isAdmin || isSuperAdmin, query.isError);
  return { ...query, config: c, cryptoDeposit: active && !!c?.crypto_deposit, fiatDeposit: active && !!c?.fiat_deposit, cryptoWithdrawal: cryptoWithdrawalProvider === "boundlesspay", fiatWithdrawal: fiatWithdrawalProvider === "boundlesspay", cryptoWithdrawalProvider, fiatWithdrawalProvider };
}