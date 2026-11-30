import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBoundlessPay } from "@/hooks/useBoundlessPay";
import { invokeBoundlessPay } from "@/lib/boundlesspay";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { RefreshCw, Loader2 } from "lucide-react";
import { toast } from "sonner";
export default function BoundlessPayReconciliation() {
  const { config } = useBoundlessPay();
  const qc = useQueryClient();
  const [eventId, setEventId] = useState("");
  const [busy, setBusy] = useState(false);
  const [testKind, setTestKind] = useState("crypto");
  const [testAmount, setTestAmount] = useState("25");
  const [message, setMessage] = useState("");
  const query = useQuery({ queryKey: ["boundlesspay-review", config?.environment], enabled: !!config, queryFn: async () => {
    const [events, transfers, checkouts] = await Promise.all([supabase.from("boundlesspay_events").select("id,event_id,amount_usd,currency,status,created_at").eq("environment", config?.environment ?? "sandbox").order("created_at", { ascending: false }).limit(100), supabase.from("boundlesspay_transfers").select("id,amount_usd,kind,status,external_id,created_at").eq("environment", config?.environment ?? "sandbox").order("created_at", { ascending: false }).limit(100), supabase.from("boundlesspay_checkouts").select("id,amount,currency,method,status,reference,created_at").eq("environment", config?.environment ?? "sandbox").neq("status", "paid").order("created_at", { ascending: false }).limit(50)]);
    if (events.error || transfers.error || checkouts.error) throw events.error || transfers.error || checkouts.error;
    return { events: events.data ?? [], transfers: transfers.data ?? [], checkouts: checkouts.data ?? [] };
  } });
  const run = async (body: Record<string, unknown>) => { setBusy(true); try { const result = await invokeBoundlessPay("boundlesspay-reconcile", body); setMessage(result.message || result.status || "Payment verified"); toast.success(result.message || "Payment re-checked"); await qc.invalidateQueries({ queryKey: ["boundlesspay-review"] }); } catch (error) { const text = error instanceof Error ? error.message : "Payment could not be checked"; setMessage(text); toast.error(text); } finally { setBusy(false); } };
  return <section className="py-6 border-t border-border space-y-4">
    <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">BoundlessPay reconciliation</h2><Badge variant="secondary">{config?.environment ?? "Sandbox"}</Badge></div>
    <div className="flex flex-wrap items-center gap-2"><Input aria-label="BoundlessPay event ID" placeholder="Payment event ID" value={eventId} onChange={e => setEventId(e.target.value)} className="max-w-sm" /><Button variant="outline" disabled={busy || !eventId.trim()} onClick={() => run({ action: "event", event_id: eventId.trim() })}><RefreshCw className="h-4 w-4 mr-2" />Re-check deposit</Button></div>
    {config?.environment === "sandbox" && <div className="flex flex-wrap items-center gap-2"><select aria-label="Test deposit type" className="rounded-md border border-input bg-background p-2 text-sm" value={testKind} onChange={e => setTestKind(e.target.value)}><option value="crypto">USDT test deposit</option><option value="fiat">Naira test deposit</option></select><Input aria-label="Test deposit amount" type="number" min="0.01" step="0.01" value={testAmount} onChange={e => setTestAmount(e.target.value)} className="w-28" /><Button variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await invokeBoundlessPay("boundlesspay-account", { kind: testKind === "fiat" ? "naira_va" : "crypto_address" }); await run({ action: "simulate", kind: testKind, amount: Number(testAmount), idempotency_key: crypto.randomUUID() }); } catch (error) { toast.error(error instanceof Error ? error.message : "Test account unavailable"); } finally { setBusy(false); } }}>Simulate deposit</Button></div>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {query.isLoading && <Loader2 className="h-5 w-5 animate-spin" />}
    {query.error && <p role="alert" className="text-sm text-destructive">Could not load BoundlessPay payment history.</p>}
    <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-border text-left text-muted-foreground"><th className="p-2">Payment</th><th className="p-2">Amount</th><th className="p-2">Status</th><th className="p-2">Review</th></tr></thead><tbody>
      {query.data?.checkouts.map(checkout => <tr key={checkout.id} className="border-b border-border"><td className="p-2 break-all">Checkout · {checkout.method === "crypto" ? "USDT" : "Naira"} · {checkout.reference}<div className="text-xs text-muted-foreground">{new Date(checkout.created_at).toLocaleString()}</div></td><td className="p-2">{checkout.currency === "NGN" ? "₦" : "$"}{Number(checkout.amount).toLocaleString()}</td><td className="p-2">{checkout.status}</td><td className="p-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => run({ action: "checkout", checkout_id: checkout.id })}><RefreshCw className="h-4 w-4 mr-1" />Re-check payment</Button></td></tr>)}
      {query.data?.events.map(event => <tr key={event.id} className="border-b border-border"><td className="p-2 break-all">Deposit · {event.currency}</td><td className="p-2">${Number(event.amount_usd).toFixed(2)}</td><td className="p-2">{event.status}</td><td className="p-2"><Button size="icon" variant="ghost" title="Re-check deposit" aria-label="Re-check deposit" disabled={busy} onClick={() => run({ action: "event", event_id: event.event_id })}><RefreshCw className="h-4 w-4" /></Button></td></tr>)}
      {query.data?.transfers.map(transfer => <tr key={transfer.id} className="border-b border-border"><td className="p-2">Withdrawal · {transfer.kind}</td><td className="p-2">${Number(transfer.amount_usd).toFixed(2)}</td><td className="p-2">{transfer.status}</td><td className="p-2"><Button size="icon" variant="ghost" title="Re-check withdrawal" aria-label="Re-check withdrawal" disabled={busy || ["completed", "failed"].includes(transfer.status)} onClick={() => run({ action: "transfer", transfer_id: transfer.id })}><RefreshCw className="h-4 w-4" /></Button></td></tr>)}
      {!query.isLoading && !query.error && !query.data?.events.length && !query.data?.transfers.length && !query.data?.checkouts.length && <tr><td colSpan={4} className="p-6 text-muted-foreground">No BoundlessPay payments yet.</td></tr>}
    </tbody></table></div>
  </section>;
}