# FinTS (HBCI) as a bank sync provider

Branch `mk`. German PIN/TAN banking as a first-class sync provider inside
Actual, so no external importer is needed.

## Why this belongs here

The importer in `baud-9600/freebsd-mports/finance/actual-fints` works, but it
writes rows through `actualpy`, which means it has to re-implement what
`reconcileTransactions` already does well:

- exact match on `imported_id`
- fuzzy match within ±7 days, scored by amount, payee and date distance
- rules, transfers and split handling run before anything is stored

As a provider, FinTS transactions go through `reconcileTransactions` like every
other bank, and the whole matching question disappears. The bank reference
becomes `transactionId` → `imported_id`, so a booking is found exactly on the
next sync; a row the user typed by hand is found by the fuzzy pass.

## What exists on this branch

`packages/sync-server/src/app-fints/`

- `services/fints-service.ts` — wraps `lib-fints`: dialog setup, TAN method
  selection, statement fetch (account and credit card), balance from the newest
  statement's closing balance, and TAN continuation. Transactions are mapped to
  the shape `normalizeBankSyncTransactions` consumes, with the bank reference
  as `transactionId` and a stable hash as fallback.
- `app-fints.ts` — routes: `POST /fints/status`, `/configure` (admin only),
  `/accounts`, `/transactions`, `/tan`.
- `#services/secrets-service` gained `fints_credentials`, stored as one JSON
  blob because all fields belong together.
- `app.ts` mounts the router under `/fints`; `package.json` depends on
  `lib-fints@^1.7.0`.

`packages/loot-core`

- `types/models/fints.ts` — account and challenge types.
- `SYNC_PROVIDERS` gained `fints`.
- `server/accounts/app.ts` — `fints-status`, `fints-configure`,
  `fints-accounts`, `fints-accounts-link`, `fints-submit-tan`.
- `server/accounts/sync.ts` — `downloadFintsTransactions` and the provider
  dispatch. A TAN requirement is surfaced as a `BankSyncError` with category
  `TAN_REQUIRED`, carrying the challenge in `reason` and the reference in
  `code`.
- The sync window for FinTS is capped at 80 days, because the bank demands SCA
  once a request reaches further back than roughly 90 days.

`packages/desktop-client`

- provider entry in the bank sync settings (`FinTS`)
- `FintsInitialiseModal` — endpoint, BLZ, user id, PIN, product id/version and
  optional TAN method, validated by a real dialog before it is stored
- `FintsTanModal` — shown automatically when a sync reports `TAN_REQUIRED`;
  submitting it retries the account
- `fints.ts` — lists the bank's accounts and opens the shared account picker
- `useLinkAccountFintsMutation`, account selection and the account-level
  "reconnect" action

## The TAN, and why it is not a bug

Atruvia demands SCA when a statement request reaches further back than roughly
90 days. Requests inside that window need no TAN, which is what makes an
automatic sync possible at all. The provider therefore:

- fetches a recent window (80 days) and lets reconciliation find the known rows,
- surfaces a TAN challenge when the bank asks for one, and
- retries the same account once the TAN has been submitted.

## Still to do

1. **Tests.** Nothing here has run against a real bank yet. The first manual
   run is the next step: configure the provider, link the three accounts and
   compare the imported rows with the bank.
2. **Balance for the account picker.** `/accounts` does not fetch balances; the
   picker shows the account without one. The sync itself reports the closing
   balance of the newest statement.
3. **Pending card transactions.** Credit card statements are fetched with
   `getCreditCardStatements`; whether the bank marks pending rows is untested.
4. **TAN during setup.** If the bank demands a TAN for the first synchronize,
   `/configure` reports it as an error; the route does not yet return the
   challenge for the setup dialog to answer.
