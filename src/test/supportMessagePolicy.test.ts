import { describe, expect, it } from "vitest";
import { SUPPORT_AI_USER_ID, supportHistoryRole } from "../../supabase/functions/_shared/supportMessagePolicy";

describe("support message author verification", () => {
  const staffIds = new Set(["staff-id"]);
  it("rejects customer-forged AI roles", () => {
    expect(supportHistoryRole({ user_id: "customer-id", is_ai: true, is_staff: false }, staffIds)).toBe("user");
    expect(supportHistoryRole({ user_id: SUPPORT_AI_USER_ID, is_ai: true, is_staff: true }, staffIds)).toBe("assistant");
  });
  it("rejects customer-forged staff roles", () => {
    expect(supportHistoryRole({ user_id: "customer-id", is_ai: false, is_staff: true }, staffIds)).toBe("user");
    expect(supportHistoryRole({ user_id: "staff-id", is_ai: false, is_staff: true }, staffIds)).toBe("assistant");
  });
});