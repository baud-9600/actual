# FinTS (HBCI) as a bank sync provider

Work in progress on branch `mk`. The goal is to make German PIN/TAN banking a
first-class sync provider inside Actual, so no external importer is needed.

## Why this belongs here

The importer in `baud-9600/freebsd-mports/finance/actual-fints` works, but it
writes rows through `actualpy`, which means it has to re-implement what
`reconcileTransactions` already does well:

- exact match on `imported_id`
- fuzzy match within ±7 days, scored by amount, payee and date distance
- rules, transfers and split handling run before anything is stored

As a provider, FinTS transactions go through `reconcileTransactions` like every
other bank, and the whole matching question disappears.

## What exists on this branch

`packages/sync-server/src/app-fints/`

- `services/fints-service.ts` — wraps `lib-fints`: dialog setup, TAN method
  selection, statement fetch, TAN continuation. Amounts and dates are mapped to
  the same shape the Enable Banking provider uses.
- `app-fints.ts` — routes: `POST /fints/status`, `/configure` (admin only),
  `/accounts`, `/transactions`, `/tan`.
- `#services/secrets-service` gained `fints_credentials`, stored as one JSON
  blob because all five fields belong together.
- `app.ts` mounts the router under `/fints`; `package.json` depends on
  `lib-fints@^1.6.0`.

## What is still missing

1. **Desktop client.** A provider entry in `useBuiltInBankSyncProviders`, a
   setup modal for the credentials (bank URL, BLZ, VR-NetKey, PIN, product id)
   and a TAN modal for `{ tanReference, challenge }`. Until that exists the
   routes can only be driven by hand.
2. **Bank adapter.** `app-enablebanking/banks/*` normalizes ASPSP quirks. FinTS
   needs the same for Atruvia: the bank reference is `AcctSvcrRef`, the purpose
   is split across `purpose` and `additionalInformation`, and credit card
   accounts arrive through a separate command.
3. **Balance.** `getAccountBalance` is wired in `lib-fints` but not exposed yet;
   the client shows it on the account page.
4. **Tests.** None of the above has run against a bank yet.

## The TAN, and why it is not a bug

Atruvia demands SCA when a statement request reaches further back than roughly
90 days. Requests inside that window need no TAN, which is what makes an
automatic sync possible at all. The provider therefore has to:

- fetch incrementally (last run minus a small overlap), and
- surface a TAN challenge when the window is too old, so the user can answer it
  once and the provider continues.

`actual-fints` already implements both behaviours and is the reference for this
provider; `lib-fints` is the same protocol on the Node side.
