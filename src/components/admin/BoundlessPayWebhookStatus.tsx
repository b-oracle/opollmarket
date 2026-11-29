import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RefreshCw, CheckCircle2, Clock, Loader2, Send } from "lucide-react";
import { useState } from "react";
import { invokeBoundlessPay } from "@/lib/boundlesspay";

export default function BoundlessPayWebhookStatus({ environment, verified }: { environment: string; verified: boolean }) {
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [testResult, setTestResult] = useState<{ status: string; message: string; eventId?: string | null; responseCode?: number | null } | null>(null);
  const sendTest = async () => {
    setSending(true);
    setTestResult(null);
    try {
      const result = await invokeBoundlessPay<{ status: string; message: string; eventId: string | null; responseCode: number | null }>("boundlesspay-webhook-test");
      setTestResult(result);
      await qc.invalidateQueries({ queryKey: ["boundlesspay-webhook-deliveries"] });
      await qc.invalidateQueries({ queryKey: ["boundlesspay-config"] });
    } catch (error) {
      setTestResult({ status: "failed", message: error instanceof Error ? error.message : "Could not request a test ping." });
    } finally { setSending(false); }
  };
  const query = useQuery({
    queryKey: ["boundlesspay-webhook-deliveries", environment],
    refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase.from("boundlesspay_webhook_deliveries")
        .select("id,created_at,environment,event_id,event_type,signature_valid,event_verified,response_status,result,message")
        .or(`environment.eq.${environment},environment.is.null`).order("created_at", { ascending: false }).limit(10);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["boundlesspay-config"] });
      return data;
    },
  });
  const latest = query.data?.[0];
  return <div className="space-y-4 border-t border-border pt-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-semibold">Webhook delivery</h3>
      <div className="flex items-center gap-2"><Badge variant={verified ? "default" : "secondary"}>{verified ? <CheckCircle2 className="mr-1 h-3 w-3" /> : <Clock className="mr-1 h-3 w-3" />}{verified ? "Verified" : "Pending delivery"} · {environment === "live" ? "Live" : "Sandbox"}</Badge>
        <Button size="icon" variant="outline" aria-label="Refresh webhook delivery" title="Refresh webhook delivery" disabled={query.isFetching} onClick={() => query.refetch()}><RefreshCw className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} /></Button></div>
    </div>
    <div className="space-y-2">
      <Button variant="outline" onClick={sendTest} disabled={sending || environment !== "live"}>
        {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Send Test Ping
      </Button>
      {testResult && <div role={testResult.status === "failed" ? "alert" : "status"} className={`text-sm space-y-1 ${testResult.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
        <p>{testResult.message}</p>
        {testResult.eventId && <p className="break-all">Test event: {testResult.eventId}{testResult.responseCode ? ` · HTTP ${testResult.responseCode}` : ""}</p>}
      </div>}
    </div>
    <dl className="space-y-2 text-sm">
      <div><dt className="text-muted-foreground">Configured forwarding address</dt><dd className="break-all">https://webhook.opollmarket.com</dd></div>
      {latest && <><div><dt className="text-muted-foreground">Latest delivery · {new Date(latest.created_at).toLocaleString()}</dt><dd role="status" className={latest.response_status >= 400 ? "text-destructive" : "text-foreground"}>HTTP {latest.response_status} · {latest.message}</dd></div>
        <div><dt className="text-muted-foreground">Signature / provider event</dt><dd>{latest.signature_valid ? "Valid signature" : "Invalid signature"} · {latest.event_verified ? "Event confirmed" : "Event not confirmed"}</dd></div></>}
    </dl>
    {query.isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
    {query.error && <p role="alert" className="text-sm text-destructive">Delivery status could not be loaded. Try refreshing.</p>}
    {!query.isLoading && !query.error && !latest && <p role="status" className="text-sm text-muted-foreground">No deliveries recorded yet.</p>}
    {latest && <div className="overflow-x-auto"><table className="w-full text-sm"><caption className="pb-2 text-left font-medium">Recent delivery attempts</caption><thead><tr className="border-b border-border text-left text-muted-foreground"><th className="p-2">Received</th><th className="p-2">Environment</th><th className="p-2">Event</th><th className="p-2">Result</th></tr></thead><tbody>{query.data?.map(delivery => <tr key={delivery.id} className="border-b border-border"><td className="p-2 whitespace-nowrap">{new Date(delivery.created_at).toLocaleString()}</td><td className="p-2">{delivery.environment ?? "Unconfirmed"}</td><td className="p-2"><div>{delivery.event_type ?? "Unknown"}</div><div className="max-w-xs break-all text-xs text-muted-foreground">{delivery.event_id ?? "No confirmed event ID"}</div></td><td className="p-2"><span className={delivery.response_status >= 400 ? "text-destructive" : "text-foreground"}>HTTP {delivery.response_status}</span><div className="min-w-40 text-xs text-muted-foreground">{delivery.message}</div></td></tr>)}</tbody></table></div>}
  </div>;
}