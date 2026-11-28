import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Copy, Loader2, RefreshCw, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/hooks/useAuth";
import { useBoundlessPay } from "@/hooks/useBoundlessPay";
import { invokeBoundlessPay } from "@/lib/boundlesspay";
import { toast } from "sonner";

export default function BoundlessPayDepositPanel({ kind }: { kind: "crypto_address" | "naira_va" }) {
  const { user } = useAuth();
  const { config } = useBoundlessPay();
  const [copied, setCopied] = useState(false);
  const query = useQuery({ queryKey: ["boundlesspay-account", user?.id, config?.environment, kind], enabled: !!user,
    retry: false, staleTime: 60000, queryFn: () => invokeBoundlessPay("boundlesspay-account", { kind }) });
  const account = query.data;
  const copy = async (value: string) => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { toast.error("Could not copy account details"); } };
  return <section className="space-y-4 py-2">
    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">{kind === "naira_va" ? "Naira receiving account" : "USDT · BNB Smart Chain"}</h3>{config?.environment === "sandbox" && <Badge variant="secondary">Test only</Badge>}</div>
    {config?.environment === "sandbox" && <p className="text-sm text-destructive">Do not send real money to test accounts or addresses.</p>}
    {query.isLoading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>}
    {query.error && <div className="space-y-3"><p role="alert" className="text-sm text-destructive flex items-start gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{query.error.message}</p><Button variant="outline" onClick={() => query.refetch()} disabled={query.isFetching}><RefreshCw className="h-4 w-4 mr-2" />Retry</Button></div>}
    {account && account.status !== "active" && <p className="text-sm text-muted-foreground">Receiving account status: {account.status}. No transfers yet.</p>}
    {account?.status === "active" && (kind === "crypto_address" ? <>
      <div className="flex justify-center py-3"><QRCodeSVG value={account.address} size={176} marginSize={2} /></div>
      <div className="flex items-center gap-2"><code className="min-w-0 flex-1 break-all text-sm">{account.address}</code><Button size="icon" variant="outline" aria-label="Copy deposit address" title="Copy deposit address" onClick={() => copy(account.address)}><Copy className="h-4 w-4" /></Button></div>
      <p className="text-sm text-muted-foreground">USDT (BEP20) only. Deposits are credited after confirmation and settlement.</p>
    </> : <dl className="space-y-3">{[["Bank", account.bank_name], ["Account name", account.account_name], ["Account number", account.account_number]].map(([label, value]) => <div key={label} className="flex items-start gap-2 border-b border-border pb-3"><div className="flex-1 min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words font-medium">{value}</dd></div><Button size="icon" variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} title={`Copy ${label.toLowerCase()}`} onClick={() => copy(value)}><Copy className="h-4 w-4" /></Button></div>)}</dl>)}
    {copied && <p role="status" className="text-xs text-primary">Copied</p>}
    {kind === "naira_va" && account?.status === "active" && <p className="text-sm text-muted-foreground">Your permanent account. Confirmed Naira transfers are converted to USD at the deposit rate.</p>}
  </section>;
}