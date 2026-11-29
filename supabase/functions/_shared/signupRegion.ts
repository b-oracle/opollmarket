// Nigeria-only sign-up policy. Pure helpers so the rule can be tested directly.
export const ALLOWED_SIGNUP_COUNTRIES = ["NG"] as const;
export const SIGNUP_TICKET_TTL_MS = 30 * 60 * 1000;
export const MAX_TICKETS_PER_IP_PER_HOUR = 5;

export function isAllowedSignupCountry(country: string | null | undefined): boolean {
  return !!country && (ALLOWED_SIGNUP_COUNTRIES as readonly string[]).includes(country.trim().toUpperCase());
}

// Supabase's edge gateway appends the real client address; take the first public entry.
export function clientIpFrom(headers: Headers): string | null {
  const candidates = [
    headers.get("cf-connecting-ip"),
    ...(headers.get("x-forwarded-for") ?? "").split(","),
    headers.get("x-real-ip"),
  ];
  for (const raw of candidates) {
    const ip = raw?.trim();
    if (ip && /^[0-9a-fA-F:.]{3,45}$/.test(ip)) return ip;
  }
  return null;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

// Fails closed: if no provider answers, the country is unknown and sign-up is refused.
export async function lookupCountry(ip: string, fetchImpl: FetchLike = fetch): Promise<string | null> {
  const providers: Array<[string, (r: Response) => Promise<string | null>]> = [
    [`https://api.country.is/${encodeURIComponent(ip)}`, async (r) => (await r.json())?.country ?? null],
    [`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code`, async (r) => {
      const j = await r.json();
      return j?.success === false ? null : j?.country_code ?? null;
    }],
    [`https://ipapi.co/${encodeURIComponent(ip)}/country/`, async (r) => {
      const t = (await r.text()).trim();
      return /^[A-Z]{2}$/.test(t) ? t : null;
    }],
  ];
  for (const [url, parse] of providers) {
    try {
      const signal = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(3500) : undefined;
      const res = await fetchImpl(url, signal ? { signal } : undefined);
      if (!res.ok) continue;
      const country = await parse(res);
      if (typeof country === "string" && /^[A-Za-z]{2}$/.test(country)) return country.toUpperCase();
    } catch { /* try next provider */ }
  }
  return null;
}

export function newTicketToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const SIGNUP_REGION_MESSAGE = "New OPoll accounts can only be created from Nigeria.";
