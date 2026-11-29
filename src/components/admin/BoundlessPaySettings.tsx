import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Save, RefreshCw, Loader2 } from "lucide-react";
import { useBoundlessPay } from "@/hooks/useBoundlessPay";
import { useAuth } from "@/hooks/useAuth";
import { invokeBoundlessPay } from "@/lib/boundlesspay";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import BoundlessPayWebhookStatus from "./BoundlessPayWebhookStatus";
const flows = [["crypto_deposit", "Crypto deposits"], ["fiat_deposit", "Naira deposits"], ["crypto_withdrawal", "Crypto withdrawals"], ["fiat_withdrawal", "Naira withdrawals"]] as const;
type Flags = Record<typeof flows[number][0], boolean>;
export default function BoundlessPaySettings() {
  const { config, isLoading } = useBoundlessPay();
  const qc = useQueryClient();
  const { isSuperAdmin } = useAuth();
  const override = async () => {
    if (!window.confirm("Skip the four test payments and unlock live payments? This is recorded with your account and the time.")) return;
    setBusy(true);
    try { const { error } = await supabase.rpc("boundlesspay_owner_override_sandbox"); if (error) throw error; await qc.invalidateQueries({ queryKey: ["boundlesspay-config"] }); toast.success("Testing skipped — live switches unlocked"); } catch (error) { toast.error(error instanceof Error ? error.message : "Could not apply override"); } finally { setBusy(false); }
  };
  const [environment, setEnvironment] = useState("sandbox");
  const [flags, setFlags] = useState<Flags>({ crypto_deposit: false, fiat_deposit: false, crypto_withdrawal: false, fiat_withdrawal: false });
  const [busy, setBusy] = useState(false);
  const [connection, setConnection] = useState("");
  useEffect(() => { if (config) { setEnvironment(config.environment); setFlags({ crypto_deposit: config.crypto_deposit, fiat_deposit: config.fiat_deposit, crypto_withdrawal: config.crypto_withdrawal, fiat_withdrawal: config.fiat_withdrawal }); } }, [config]);
  const save = async () => {
    setBusy(true);
    try { const { error } = await supabase.rpc("boundlesspay_set_config", { _environment: environment, _crypto_deposit: flags.crypto_deposit, _fiat_deposit: flags.fiat_deposit, _crypto_withdrawal: flags.crypto_withdrawal, _fiat_withdrawal: flags.fiat_withdrawal }); if (error) throw error; await qc.invalidateQueries({ queryKey: ["boundlesspay-config"] }); toast.success("BoundlessPay settings saved"); } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save payment settings"); } finally { setBusy(false); }
  };
  const check = async () => { setBusy(true); try { const result = await invokeBoundlessPay("boundlesspay-ping"); await qc.invalidateQueries({ queryKey: ["boundlesspay-config"] }); setConnection(result.connected ? "Connection accepted and saved" : "Connection not verified"); } catch (error) { setConnection(error instanceof Error ? error.message : "Connection not verified"); } finally { setBusy(false); } };
  return <section className="border-y border-border py-6 space-y-4">
    <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">BoundlessPay payments</h2><Badge variant="secondary">{config?.environment === "live" ? "Live" : "Sandbox"}</Badge></div>
    {isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <>
      <div className="max-w-sm space-y-2"><Label htmlFor="boundlesspay-environment">Payment environment</Label><select id="boundlesspay-environment" className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={environment} onChange={e => { setEnvironment(e.target.value); setFlags({ crypto_deposit: false, fiat_deposit: false, crypto_withdrawal: false, fiat_withdrawal: false }); }}><option value="sandbox">Sandbox — staff tests only</option><option value="live">Live — requires verified setup</option></select></div>
      <div className="grid gap-4 sm:grid-cols-2 max-w-2xl">{flows.map(([key, label]) => <div key={key} className="flex items-center justify-between gap-4"><Label htmlFor={`bp-${key}`}>{label}</Label><Switch id={`bp-${key}`} checked={flags[key]} onCheckedChange={value => setFlags(old => ({ ...old, [key]: value }))} disabled={busy || (environment === "live" && !(config?.connection_verified && config?.webhook_verified && config?.sandbox_verified))} /></div>)}</div>
      <p className="text-sm text-muted-foreground">{environment === "sandbox" ? "Test money stays separate. Visitors continue using current payment providers." : "Live activation needs accepted credentials, a verified webhook, and successful tests for all four payment flows."}</p>
      {environment === "live" && <ul className="text-sm text-muted-foreground space-y-1" aria-label="Live payment verification">
        <li>Crypto withdrawal provider: {flags.crypto_withdrawal ? "BoundlessPay" : "Legacy fallback"}</li>
        <li>Naira withdrawal provider: {flags.fiat_withdrawal ? "BoundlessPay (bank and BpayTag)" : "Legacy bank fallback"}</li>
        <li>Connection: {config?.connection_verified ? "Verified" : "Not verified"}</li>
        <li>Signed webhook delivery: {config?.webhook_verified ? "Verified" : "Not verified"}</li>
        <li>All four sandbox payment flows: {config?.sandbox_override_at ? `Skipped by owner on ${new Date(config.sandbox_override_at).toLocaleString()}` : config?.sandbox_verified ? "Verified" : "Not verified"}</li>
      </ul>}
      {environment === "live" && isSuperAdmin && config?.environment === "live" && config.connection_verified && config.webhook_verified && !config.sandbox_verified && <Button variant="destructive" onClick={override} disabled={busy}>Owner override: skip payment tests</Button>}
      <div className="flex flex-wrap gap-2"><Button onClick={save} disabled={busy}><Save className="h-4 w-4 mr-2" />Save payment settings</Button><Button variant="outline" onClick={check} disabled={busy}><RefreshCw className="h-4 w-4 mr-2" />Check BoundlessPay connection</Button></div>
      {connection && <p role="status" className="text-sm">{connection}</p>}
      <BoundlessPayWebhookStatus environment={config?.environment ?? "sandbox"} verified={config?.webhook_verified ?? false} />
    </>}
  </section>;
}