# Architecture rules
- Client price fallbacks share a session-gated request helper; signed-out views use broadcast caches and free crypto providers without calling the protected commodity endpoint.
- User direct market inserts are drafts only; publishing uses atomic fee finalization, and the legacy uncharged creation helper is service-only.
- Partner webhook dispatch and retries require saved market or deposit ownership for each receiving key; unscoped events fail closed to prevent cross-partner disclosure.
- Support conversation roles require verified author identity; customer-writable message flags never establish staff or AI authorship.
- Deposit currency floors are shared by checkout validation, crediting and form validation; staff review cannot waive them. Owner-approved legacy exceptions must match one immutable checkout/recipient/currency/amount tuple in both processor and database guard and retain the original atomic dedupe key, preventing general waivers and duplicate credits.
- Scheduled writers must validate service, scheduler, or staff credentials before provider calls; ordinary user sessions are insufficient.
- Spreadsheet exports must neutralize formula prefixes before CSV quoting or HTML escaping; display names and titles are untrusted.
- Recording deletion must remove the host-owned storage object before clearing its reference; issued playback links must stop working.
- Business email lookups must be scoped through confirmed trades on markets owned by the business's keys; arbitrary customer IDs are not authority.
- Shared pure input-policy helpers must back redirect, search-filter, broadcast-destination and private-admission guards so their security rules can be tested directly.

- Manual withdrawal finalization must use the service-only atomic RPC and require matching transaction and balance debit evidence; automated provider payouts require reconciliation, preventing invented refunds and double settlement.
- Registration domain checks must run in Auth lifecycle triggers, with the client check only providing immediate feedback; this also covers partner-created accounts and email changes.
- Partner registration must use an isolated public signup client and return only verification instructions, never admin-created users or sessions; this prevents partner keys from asserting email ownership.

- Public commission settings use an explicit-column, read-only owner-executed view over the admin-only settings table, so creators can load eligibility configuration without gaining direct table access; preserve this boundary when extending settings.
- First-prediction submissions use the dedicated quote-and-submit helper to fetch the selected option or binary side's current price before invoking place-bet; this avoids fixed-price rejections without weakening server validation.
- BoundlessPay uses environment-scoped customer accounts, a separate sandbox ledger, and service-only atomic payment RPCs; simulated money must never touch real balances or transactions.
- BoundlessPay provider switches are fail-closed, staff-only in sandbox, and gated by verified live setup; preserve legacy payment code and histories for rollback and old receiving addresses.
- Withdrawal fallback requires an explicit saved provider switch; missing configuration, failed verification, or an attempted BoundlessPay payout must never silently select a legacy provider, preventing cross-provider duplicate payouts.
- Treat payment timeouts as unknown, retain the original withdrawal payload and provider idempotency key, and refund only verified terminal failures; this prevents duplicate payouts and refunds.
- Payment connection checks persist only connectivity for the checked environment; webhook delivery and sandbox-flow verification require independent evidence, preventing untested live activation.
- Webhook delivery logs store only safe metadata with admin-only reads and service-only writes; verification requires both a valid signature and a provider-confirmed event in the selected environment, independently of deposit processing.
- Webhook test requests are admin-only and validate the fixed provider endpoint's domain and environment; request acceptance never changes verification flags.- The final BoundlessPay live gate may be cleared only by the super-admin owner-override RPC, which requires verified connection and webhook and records actor and time; never set the flag elsewhere.

- Deposits use one-time BoundlessPay checkout sessions (crypto USDT; bank_transfer temporary Naira account) recorded in boundlesspay_checkouts; webhook credits only after re-fetching the session and matching our stored reference, so amounts cannot be spoofed.
- BpayTag withdrawals reuse the fiat (NGN) withdrawal flow, stored with request_payload.method="bpay_tag"; only tag/amount/currency/note are sent to /bpay-transfers with the original idempotency key, so no schema change and the same reserve/refund guarantees apply.
- Paid promotions (boosts, market/space alerts) and Quick Trade rounds/bets are created only server-side after charging; clients have no INSERT on those tables, so nothing activates without payment.
- Protected profile fields (verification level, KYC status beyond "pending", block state, unlimited markets) and partner rate limits are guarded by triggers; change them only via staff/service paths.
- Copy trades must bind to a verified recent source trade and dedupe via webhook_event_ledger; never trust client amounts or shares.
- SECURITY DEFINER trigger guards must decide caller type from `auth.role()` (request JWT), never `current_user`, because definer functions always run as the owner and would skip every check.
- Email/password sign-ups require a one-time server-issued pass (`signup-ticket`, hashed in service-only `signup_tickets`) enforced by an auth.users BEFORE INSERT trigger, so the region rule cannot be skipped by calling the auth API directly; Google sign-ups are checked on first sign-in by `signup-region-check`.
- Users may only file identity-verification submissions as pending; approval stays with staff via review-kyc.
- PIN/2FA is server-enforced per sign-in session: verify-security/setup flows record `security_verified_sessions`; the PostgREST pre-request hook and restrictive RLS on private tables call `security_session_ok()`, and money/private edge functions call `requireSecuritySession`; new private tables or user-callable money functions must join this gate.
- First-time PIN setup must refuse when a PIN already exists; replacing a PIN requires the old one, so a password alone can never mint a verified session.
