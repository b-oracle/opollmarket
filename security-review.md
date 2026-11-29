# Security review

## Applied and verified
- Removed direct customer writes to withdrawal requests.
- Restricted balance, platform-pool, settlement and unchecked server-side write helpers from public callers; unowned write helpers are server-only.
- Manual approval/refunds now require a linked pending withdrawal transaction and matching debit evidence, finalized atomically. Automated provider withdrawals cannot be manually refunded without provider reconciliation.
- Restricted legacy payout verification and payout-status/hash updates to authenticated super admins.
- Restricted the scheduler-header helper containing the job secret to servers.
- Removed unescaped HTML injection from market structured data.
- Enforced all 45 requested email-domain bans during signup and email changes, including subdomains.
- Deleted all nine matching accounts. Database verification returned zero matching accounts, fraudulent-account profiles, balances and withdrawals, and uploads owned by the removed accounts.

## Other findings requiring further investigation
The completed deep scan identified additional risks; these are not claimed fixed by this change:
- Partner API account creation can auto-confirm accounts, and business profile lookup may not be scoped to the partner's own customers.
- Market-alert destinations, support-message identity, private-space membership and DM request acceptance need tighter ownership checks.
- Audit log writers may impersonate another actor and interfere with treasury cooldowns.
- Notification/email queue access and external-data lookup endpoints need access and request-scope review.
- Spreadsheet exports may interpret user content as formulas.
- Deleted recording links may remain usable in public storage.

## Incident limitations
The suspicious withdrawal requests had no linked balance reservation or dispatched provider payout in the records reviewed. An unexplained main-balance credit was also present; the affected account and its balance are deleted, but its originating path is not conclusively established. Do not treat this as confirmation that every attack path is closed.

Payment-provider records, blockchain transactions, backups and infrastructure logs cannot be erased by deleting app accounts. No real payout was submitted during verification. A signed-in non-admin session was rejected from owner-only cleanup; owner approval/refund UI was not exercised with a real payment.