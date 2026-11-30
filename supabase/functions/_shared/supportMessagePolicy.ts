export const SUPPORT_AI_USER_ID = "00000000-0000-0000-0000-000000000001";

export function supportHistoryRole(message: { user_id: string; is_staff: boolean; is_ai: boolean }, staffIds: ReadonlySet<string>): "assistant" | "user" {
  if (message.is_ai && message.user_id === SUPPORT_AI_USER_ID) return "assistant";
  return message.is_staff && staffIds.has(message.user_id) ? "assistant" : "user";
}