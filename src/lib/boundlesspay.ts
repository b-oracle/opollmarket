import { supabase } from "@/integrations/supabase/client";
export async function invokeBoundlessPay<T = Record<string, any>>(name: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let message = data?.error;
    try { message ||= (await error.context?.json())?.error; } catch { /* no readable response */ }
    throw new Error(message || "BoundlessPay is unavailable. Please try again.");
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}