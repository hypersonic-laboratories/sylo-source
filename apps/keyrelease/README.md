# Key-release Worker

How a routine's or a task's keys reach your Sylo while every device sleeps, and a browser's grant's while that browser is connected
([`docs/specs/key-release/v1.md`](../../docs/specs/key-release/v1.md)): the key-release Worker holds its generations' master secrets, and
one Durable Object per person (`PersonObject`, account and slot `main`, in its deployment's jurisdiction: production's the US, staging's the EU, chosen by `personJurisdiction` alone) checks each redemption, opens the deposit
the backend holds, and releases its keys to the activation of the person's Durable Object that asks, with a receipt it signs.

- **No public route.** No `workers.dev` or preview address, no route, no custom domain: the edge Worker's service binding `KEYRELEASE` is
  the only way in. `tools/src/keyrelease-config.test.ts` holds the config to that.
- **The binding's routes** (rule 27): `POST /v1/redeem/{account}`, `POST /v1/stamp/{account}`, `POST /v1/cancel/{account}`,
  `GET /v1/heads/{account}`, `GET /v1/state/{account}` and `POST /v1/purge/{account}`, checked as rule 26 says
  (`@sylo/protocol/keyrelease/binding`), then handed to the object of that account, which checks the address is its own. `purge` (rule 52)
  is the edge's, once the backend deleted the account: the object deletes everything it keeps and begins its storage again.
- **What an object keeps** (rule 35): its pin and the heads of its pinned chain, the rotation record (how many rotation heads that chain
  holds, which a pin reset leaves), cancel records, the ids of deposits a rotation spent, the receipt chain's head, budgets, kept
  receipts and releases (sealed to activations it can't open), and last-seen stamps. Never a deposit or a key: each redemption fetches the
  newest chain and the deposit from the backend, with the Worker's own service key, redeems and releases in the crypto core, and keeps nothing.
- **A root key rotation** (rules 80 to 82): a `!rotate` head is pinned like any other, by the chain's own rules and with no clock, and a head
  of the identity it replaced is refused (`old_identity`). A chain the backend serves that parts from the pin is taken only where a rotation
  replaces a plain fork (the core's `replaceFork`), on a redemption, a stamp, or a rotation head on `cancel` that follows on from no pin. `cancel` carries what the edge's route took with no
  credential, so that last fetch happens only for a head the object has verified on the heads it keeps, and at most once in 30 seconds. Once
  a rotation is pinned, a deposit that gives only epochs older than it is `rotated_epoch` and spent. `state` answers the current identity,
  the trusted set and the rotation record. `src/rotation.test.ts` holds it, on the rotation vectors' chains.
- **One request at a time** per object (rule 34), so two requests for one occurrence never both count as its first.
- **A browser's grant** (rules 53 and 54): a web intent is released once for each activation, only with the companion proof its browser
  signed for that activation, which the object checks without the connection's challenge (only your Sylo knows it); the inactivity rule
  doesn't apply.
- **The Locked folder's password** (rules 73 to 75, routes `lockpw`, `lockpwset` and `lockpwstate`): the object keeps, per lock, a verifier `H(t)` that only the generation's password
  key (made from the master secret) can answer, the count of wrong tries, the wait and whether the password is off, in `src/lock-pw.ts`. A try is counted before anything is worked
  out (five wrong, then a minute, an hour after the tenth, off after the twentieth); a request is fresh for five minutes and answered once; a set, change or removal needs a
  presence-signed `lock-pw` statement, checked against the newest chain and numbered as the next. No password, hash or key is kept; `src/lock-pw.test.ts` holds the limits to it.
- **Logs** hold the route, the status, the code and the duration: never an intent, a key object, a receipt, a head or an account.

## Configuration

| Name | Kind | What |
|---|---|---|
| `SYLO_ENV` | var | `local`, `staging` or `production` |
| `SIGNING_GENERATION` | var | The generation whose key signs receipts (rule 6) |
| `MASTER_SECRET_<n>` | secret | Generation `<n>`'s master secret, base64url of 32 bytes, from `pnpm --filter @sylo/tools keyrelease-secret master` |
| `KEYRELEASE_SERVICE_KEY` | secret | `<name>:<base64url of its 32-byte private key>`, from `keyrelease-secret service-key`; its public half is the backend's `KEYRELEASE_SERVICE_KEYS` |
| `BACKEND_URL` | secret | The backend's origin |
| `KEYRELEASE_KEY_SET` | local only | The local key set the backend takes too, which the Worker checks its signing generation against |

Without the signing generation's secret, its service key or the backend's address, it serves no redemption (503 `unavailable`).
[`docs/ops/secrets.md`](../../docs/ops/secrets.md) has the secrets' runbooks, and [`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md) the
staging setup, which stays dormant until the repository variable `KEYRELEASE_DEPLOY` is `on`.

## Run it locally

With the crypto core's module built (`pnpm build:wasm`), `pnpm --filter @sylo/tools keyrelease-secret master --env local --generation 1` and
`... service-key --env local --name keyrelease-local` write `apps/keyrelease/.dev.vars` (add `BACKEND_URL=http://127.0.0.1:8080`), and print
the local key set and public key, which go in the backend's `.env` as `KEYRELEASE_KEY_SET` and `KEYRELEASE_SERVICE_KEYS`. Then
`pnpm --filter @sylo/keyrelease dev`, beside the edge's `pnpm dev`: the edge's binding finds it by name.

## Tests

`pnpm exec vitest run --project "keyrelease (workerd)"`: the Worker end to end in workerd, against a backend that checks every request's
signature (`src/test-backend.ts`), and the spec's `inactivity` and `redeem_check` vectors through `src/rules.ts`.
