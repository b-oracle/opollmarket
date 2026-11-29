# Roadmap
- [x] Add admin webhook delivery status and latest delivery result, recording real signed delivery evidence without bypassing activation checks (15 tests passed; unsigned proxy delivery recorded as HTTP 401; signed-in panel viewing blocked by account PIN).
- [x] Prepare BoundlessPay accounts, verified deposits, withdrawals, and reconciliation without enabling live payments.
- [x] Add payment-provider controls and wire all four payment flows, retaining legacy records and rollback.
- [ ] Verify signed webhook delivery and all four sandbox payment flows — awaiting actual delivery and successful flow evidence; live credentials cannot run sandbox tests.
- [x] Persist successful BoundlessPay connection checks and show the remaining live activation checks without bypassing them.
- [x] Correct first-prediction pricing and verify rejection messages (four regression tests passed; build OK; no real-money prediction placed).
- [x] Admin-adjustable minimum first prediction (UI, server, API, Terms)
- [x] How-to page: video gallery, admins/support add YouTube links, no-ads looping player, remove "Soon" badge
- [x] Fix creator verification settings access and verify configured BC400 contracts load (public access tests and signed-in page request passed; connected-wallet eligibility not exercised).
