import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Copy, Loader2, AlertTriangle, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useBoundlessPay } from "@/hooks/useBoundlessPay";
import { invokeBoundlessPay } from "@/lib/boundlesspay";
import { toast } from "sonner";
import { MIN_DEPOSIT_NGN, MIN_DEPOSIT_USD, meetsDepositMinimum } from "../../supabase/functions/_shared/depositMinimums";

type Checkout = Record<string, any>;

export default function BoundlessPayDepositPanel({ kind }: { kind: "crypto_address" | "naira_va" }) {
  const { config } = useBoundlessPay();
  const isCrypto = kind === "crypto_address";
  const minimum = isCrypto ? MIN_DEPOSIT_USD : MIN_DEPOSIT_NGN;
  const [amount, setAmount] = useState("");
  const [session, setSession] = useState<Checkout | null>(null);
  const [status, setStatus] = useState<string>("awaiting_payment");
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: () => invokeBoundlessPay<Checkout>("boundlesspay-checkout", { method: isCrypto ? "crypto" : "bank_transfer", amount: Number(amount) }),
    onSuccess: data => { setSession(data); setStatus(data.status ?? "awaiting_payment"); },
  });
  // Poll our own record (updated by the signed webhook) for the payment result.
  useEffect(() => {
    if (!session || status === "paid") return;
    const t = setInterval(async () => {
      const { data } = await supabase.from("boundlesspay_checkouts").select("status").eq("session_id", session.id).maybeSingle();
      if (data?.status) setStatus(data.status);
    }, 8000);
    return () => clearInterval(t);
  }, [session, status]);
  const copy = async (value: string) => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { toast.error("Could not copy"); } };
  const reset = () => { setSession(null); setAmount(""); create.reset(); };
  const row = (label: string, value: string) => <div key={label} className="flex items-start gap-2 border-b border-border pb-3"><div className="flex-1 min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-all font-medium">{value}</dd></div><Button size="icon" variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => copy(value)}><Copy className="h-4 w-4" /></Button></div>;
  return <section className="space-y-4 py-2">
    <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">{isCrypto ? "USDT · BNB Smart Chain" : "Naira bank transfer"}</h3>{config?.environment === "sandbox" && <Badge variant="secondary">Test only</Badge>}</div>
    {!session && <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (meetsDepositMinimum(Number(amount), isCrypto ? "USD" : "NGN")) create.mutate(); }}>
      <div className="space-y-1.5"><Label htmlFor="bp-amount">{isCrypto ? "Amount (USD)" : "Amount (₦)"}</Label><Input id="bp-amount" inputMode="decimal" type="number" min={minimum} step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder={isCrypto ? "10.00" : "5000"} /><p className="text-xs text-muted-foreground">Minimum deposit: {isCrypto ? "$2" : "₦2,000"}</p></div>
      {create.error && <p role="alert" className="text-sm text-destructive flex items-start gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{create.error.message}</p>}
      <Button type="submit" className="w-full" disabled={!meetsDepositMinimum(Number(amount), isCrypto ? "USD" : "NGN") || create.isPending}>{create.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}{isCrypto ? "Get payment address" : "Get account to pay into"}</Button>
      <p className="text-xs text-muted-foreground">{isCrypto ? "A one-time address is created for this deposit. A small network fee is added on top." : "A one-time account is created for this exact amount. It expires in 60 minutes."}</p>
    </form>}
    {session && status === "paid" && <div className="space-y-3 text-center"><p className="font-semibold text-primary">Payment received — your balance has been credited.</p><Button variant="outline" onClick={reset}>New deposit</Button></div>}
    {session && status !== "paid" && <>
      {isCrypto ? <>
        <div className="flex justify-center py-2"><QRCodeSVG value={session.address} size={168} marginSize={2} /></div>
        <dl className="space-y-3">{row("Send exactly (USDT BEP20)", String(session.pay_amount))}{row("Address", session.address)}</dl>
        {session.hosted_url && <Button asChild variant="outline" className="w-full"><a href={session.hosted_url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4 mr-2" />Open payment page</a></Button>}
        <p className="text-sm text-muted-foreground">USDT on BNB Smart Chain only. ${Number(session.amount).toFixed(2)} is credited once the full amount arrives.</p>
      </> : <dl className="space-y-3">{row("Amount", `₦${Number(session.pay_amount).toLocaleString()}`)}{row("Bank", session.bank_name)}{row("Account name", session.account_name)}{row("Account number", session.account_number)}</dl>}
      <p className="text-xs text-muted-foreground">{["expired", "cancelled", "failed", "underpaid"].includes(status) ? `This payment is ${status}.` : `Waiting for payment… expires ${session.expires_at ? new Date(session.expires_at).toLocaleTimeString() : "in 60 minutes"}.`}</p>
      <Button variant="ghost" className="w-full" onClick={reset}>Start over</Button>
    </>}
    {copied && <p role="status" className="text-xs text-primary">Copied</p>}
  </section>;
}
