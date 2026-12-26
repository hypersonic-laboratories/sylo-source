# Backend

The backend: a Node service (Hono on Node's HTTP server) with Postgres, run on Railway, and a Cloudflare R2 bucket
for blobs, each in the environment's own place (production: Railway's US East and R2's US jurisdiction; staging: EU West and the EU jurisdiction). It holds accounts, sessions, devices and key bundles, sealed records and blobs, each person's Unlock Log, the
deposits routines leave for the key-release Worker, and each device's push token, through which it sends notifications straight
to APNs and FCM (a fixed alert, and the words sealed to the person's devices, which it carries unopened); what a person writes reaches it only as ciphertext, but for the reports they choose to send the team. Setting it up on Railway: [`docs/ops/railway.md`](../../docs/ops/railway.md).

## Routes

- `GET /health`: `ok`, or 503 with a code when this instance can't serve: `draining` (shutting down), `database_unavailable` (Postgres didn't
  answer within 3 s), or `schema_behind` (the database lacks a migration this build ships). Railway moves traffic to a new deployment only
  once it answers `ok`.
- **Sign-in** (`/auth/...`, below): outside the backend API spec, which leaves sign-in to the backend.
- **The backend API spec's routes** (`/v1/...`): [`docs/specs/backend-api/v1.md`](../../docs/specs/backend-api/v1.md), checked in its rule 10's
  order (`src/v1/pipeline.ts`) against the target exactly as the request line carried it, never decoded or normalized. Every route of the spec
  is served; without a place for blobs (neither the bucket's `BLOB_*` variables nor `BLOB_DIR` set) the four blob routes answer 503
  `{"error":"unavailable"}`, before any byte of a body is read.
- Anything else: 404 `{"error":"not_found"}`. A failure answers 500 `{"error":"internal"}` and logs only the error's class and code.

**From a browser.** The web app runs on another origin, as does the desktop app's window (`tauri://localhost` on macOS and Linux,
`https://tauri.localhost` on Windows), so sign-in and the spec's routes answer CORS for the origins `APP_ORIGINS` lists and for the deployment's own Chrome Web Store extension's (`SYLO_ENV` picks it from `packages/protocol/src/extension-store.ts`, so no setting is needed: `chrome-extension://ibjjkpklpgadghnpbgffdbbhclipigfl`, staging's own unlisted item, for staging and a local backend, `chrome-extension://jlbpfmfleabadilfbkchjbcnpmpmikco`, the public item, for production, and never another environment's), and for no other; never `*`, and never with credentials, as every request carries its own token. A preflight from a listed origin gets 204, allowing
`GET`, `POST`, `PUT` and `DELETE` with `Authorization`, `Content-Type` and `Sylo-Proof`, cached for 10 minutes; from any other, 403. Any other
request is served as it came, its answer naming the origin (and exposing `Sylo-Api-Version`) only when it's listed. The health check stays
same-origin.

## Sign-in and sessions

Signing in makes a **session**: 32 random bytes the device keeps, of which the backend keeps only the SHA-256. It ends 30 days after its last
renewal, and a year after its sign-in however often it's renewed. From a session come **session tokens**, which the backend signs with its own
Ed25519 key and which last 15 minutes, in pairs: a **backend token** for app requests (rule 18) and an **edge token** for connections to the
person's Sylo (rule 17). Each names its side in `aud`, and each side refuses the other's, so a token the edge reads off a connection is no
credential here. The backend checks a backend token on every app request, and also that its session is live, so signing out stops a session's
tokens here at once and at the edge when they expire. A session's row is forgotten a day after it expires or is signed out.

A token is `<key name>.<claims>.<signature>` (`packages/protocol/src/api/session-token.ts`): the claims name the session, the user, the side it's
for, the environment, when it was issued and when it ends; `dev` when the session came from dev sign-in (only those reach the edge's dev routes);
and once the user's genesis head is stored, their account id and the Sylo slot `main`. It names the key that signed it, so the key can change by
overlap: the edge and the backend take one or two public keys by name, each a canonical Ed25519 key of no small order; at start the backend also has the core check each is a point of the curve.

**The first genesis is bound to sign-in.** The device that will make the account sends its identity public key with its sign-in (`identity`),
and the session keeps it. `post_bundle_head` takes a genesis only under a session whose identity is the genesis's (else `bundle_refused`,
detail `key_mismatch`), so a session token taken from the person can't start their account under someone else's identity. A sign-in from a
device that won't make the account leaves `identity` out.

Every sign-in answers `{"session", "backendToken", "edgeToken", "expires", "user"}`; refusals are `{"error": <code>}`. Bodies are strict JSON of
at most 1024 bytes. No answer is cached; each request logs one line with the route, the status and a refusal's code, and no log line holds an
address, a code, a challenge, a secret or a token; the one line a standalone server with no mail sender prints for a code is outside the log
("A standalone server", below).

| Route | Takes | Answers |
|---|---|---|
| `POST /auth/dev` | `name`, `at`, `nonce`, optional `identity`, `sig`: a dev user's name and an Ed25519 signature, by the key `DEV_SIGN_IN_KEYS` lists for them, over `sylo-dev-sign-in/1`, this backend's own origin, the environment, the name, `at`, `nonce` and `identity` (or nothing), one per line. `at` within 60 s of now, `nonce` used once | A new session. Not in production or on a standalone server, nor where `DEV_SIGN_IN_KEYS` or the backend's origin is unset: 404 `not_found` |
| `POST /auth/email/start` | `email`: an ASCII address, lower-cased | `{"challenge"}`, once a 6-digit code is sent there through Cloudflare Email Sending. Ten codes per address a day, every one counted, used or not, until a day passes (`rate_limited`); a code whose email Cloudflare refused counts for nothing, and one whose send ended with no answer either way (after a second try) counts, as it may have gone out (both `email_failed`); `email_unavailable` without `CLOUDFLARE_EMAIL_TOKEN`, but on a standalone server, which prints the code instead. There, only for an address `ALLOWED_EMAILS` lists: any other gets a challenge all the same, past the same limits and counted against its source and itself as any ask is, with nothing kept or sent for it |
| `POST /auth/email/verify` | `challenge`, `code`, optional `identity` | A new session, for the address's user, made on its first sign-in. A code works once, for 10 minutes; five wrong codes burn the challenge (`wrong_code`, then `code_expired`). On a standalone server a challenge an unlisted address was given takes no code: it is answered as a row would be, `wrong_code` to the millisecond of its 10 minutes, burned by the fifth, then `code_expired`, across a restart too; nor does one for an address taken off the list since (`wrong_code`), and no user is made for either |
| `POST /auth/token` | `session`: the session's secret | `{"backendToken", "edgeToken", "expires"}`, and the session now ends 30 days from now (never past a year from its sign-in); `unauthenticated` once it ended. One statement, so a sign-out racing it never comes undone. On a standalone server a session whose user's address is no longer listed is ended instead (`unauthenticated`) |
| `POST /auth/sign-out` | `session` | `{}`, whether or not the session was still live |
| `POST /auth/phone` | With `Authorization: Bearer <backend token>`: `idToken`, the ID token Firebase's phone step gave the app | `{"phoneVerified"}`, the time in ms the session's user is now phone-verified from. `phone_refused` (400) for a token that isn't Firebase's for this project, from a phone sign-in made in the last 10 minutes, naming a phone number; `phone_unavailable` (503) without `FIREBASE_PROJECT_ID`, or while Google's keys can't be fetched; `unauthenticated` without a live session's backend token |
| `GET /auth/phone` | With `Authorization: Bearer <backend token>` | `{"phoneVerified"}`: when the user last verified a phone, or `null` |
| `GET /auth/account` | With `Authorization: Bearer <backend token>` | `{"email", "phoneVerified"}` for the session's own user: the address they signed in with (`null` for a dev sign-in) and when they last verified a phone, or `null`. Never another user's |

A code's row is keyed by the SHA-256 of its 16-byte challenge id, which only the client holds, and keeps SHA-256(challenge id ‖ code): a reader
of the table has nothing to search. Cloudflare gets the address, the code and the email, never the challenge id. Its API takes no idempotency
key, so the one retry a send gets after an answer that never came may deliver the same code twice. An email that may not go twice, an answer to a report, gets no retry (`once`).

A dev user's key pair is theirs: the terminal client keeps the private half (`pnpm --filter @sylo/chat dev-key`), and `DEV_SIGN_IN_KEYS` holds
only public halves, so nothing secret is set on the backend for dev sign-in. The session token key pair comes from
`pnpm --filter @sylo/api session-key <name>`, which writes JSON to a pipe and refuses a terminal ([`docs/ops/secrets.md`](../../docs/ops/secrets.md)).
The edge's service key comes from `pnpm --filter @sylo/api service-key <name>` the same way: the crypto core makes it, a Sylo protocol key, and
the tool only moves its bytes out; its private half is the edge's Worker secret `EDGE_SERVICE_KEY`, its public half goes in `SERVICE_KEYS`.

**Phone verification, for the demo.** Until a sign-in of our own proves a phone number, the app runs Firebase's phone step and posts the ID token
it gets to `/auth/phone` (`src/auth/firebase.ts`). The backend checks it with Google's public keys alone, RS256, fetched from Google's JWK set and
kept for their Cache-Control max-age (a minute to a day); a key id the kept set lacks is refused without fetching again. The token must be for
`FIREBASE_PROJECT_ID` (`aud`, and `iss` as `https://securetoken.google.com/<project>`), live, issued within an hour of its end, from a phone sign-in
(`firebase.sign_in_provider`) made in the last 10 minutes, and name an E.164 `phone_number`. The user keeps only when it passed
(`phone_verified`), never the number or Firebase's user id; sign-in and sessions stay the backend's own.

### Emails

Every email the backend sends (the code, the welcome, a new device's and new recovery words' notices, one reminder, a deletion's emails) is
drawn in one layout from `src/mail/`; `src/mail/EMAILS.md` is the rule for adding one, and the backend API spec's rules 210 to 215 the contract.
`pnpm --filter @sylo/api mail-preview` writes every email, light and dark, to `mail-previews/`. Without a sender none goes, but a standalone
server's sign-in code, which it prints ("A standalone server"). Notices queue in `api.mail_outbox` and go out once a minute; the welcome's and the
reminder's download page is the one of the environment the backend checks under; the reminder's stop link opens:

| Route | Takes | Answers |
|---|---|---|
| `GET /mail/stop?k=<key>` | the 32-byte key from a reminder, b64u | A page asking whether to stop reminders, with a button that posts back; changes nothing. 404 for a key of another length |
| `POST /mail/stop?k=<key>` | any body up to 1 KiB, never read (a mail app's one-click sends `List-Unsubscribe=One-Click`) | A page saying reminders are stopped, once the key's user is marked; 404 for a key the backend doesn't hold |

## Requests and bodies

Every credential a request's headers carry is checked before a byte of its body is read: an app request's token and session, or a service
request's rule 15 steps 1 and 2. A declared length past the route's limit is refused at once; under a refused credential a chunked body is read
to nowhere (up to the limit and about a second) to tell `too_large` from the refusal. A service request's signature covers its body's
SHA-256, which no header carries, so its steps 3 and 4 need the body: it is read, up to its route's limit, before the signature is checked, as
an app write's body is before its request proof, and an activation request (rule 83) covers it too. Every body read is hashed as it streams in:
a JSON body is kept as well, to be decoded; a blob's bytes go to a file as they come (its first 4096 bytes, where the envelope's header is, kept
in memory), the file removed once the request is answered, so no blob is ever held whole. A body left unread is drained to nowhere for at most
a second after the answer, then the connection is dropped.

## Sealed data and the Unlock Log

- **Intents** (`src/v1/intents.ts`): your Sylo registers each intent (`post_intent`) before it uses it; every service request to a route that
  takes one is checked again (rules 26 and 83): an intent registered for the account the request names, verified now against the stored chain
  and the user's cancel records, then the activation request against the intent and the request's digest. The core checks both. A routine,
  task or renewal intent needs a receipt checked with the key-release Worker's key from the build (`src/keyrelease.ts`), and none is built in
  yet, so no request under one is taken. Request logs name an intent by its registration number, never its id. An intent is kept a day past
  its `exp`, a day longer than rule 29 asks, then forgotten with its read budget: no renewal outlives its root, so a root goes with its renewals
  or after them. A request under a forgotten intent answers `unknown_intent`. `post_cancel` keeps cancel records for good (`src/v1/cancels.ts`).
- **Records** (`src/v1/records.ts`): changesets apply all at once or not at all, in one transaction holding the user's row, with the
  idempotency key claimed inside it, so a retry gets its first answer and one overlapping its first attempt waits for it. Your Sylo's reads are
  withheld, served or refused as rules 57 to 60 say; the root's read budget is charged and the `read` entry appended in the transaction that
  selects the page, which commits before any byte of the answer is written. Its deletes, overwrites and re-wraps append a `write` entry in the
  transaction that applies them. Changes are kept for good, so only a cursor past the latest is `cursor_expired`.
- **Blobs** (`src/v1/blobs.ts`, `src/blob-store.ts`, `src/s3.ts`): the bytes a blob was first uploaded as go to the bucket (Cloudflare R2, by its S3
  API, path-style, region `auto`; [`docs/ops/secrets.md`](../../docs/ops/secrets.md)) under a name the backend makes, sent with the SHA-256 taken as
  they streamed in, which the bucket checks; the database keeps the header as it stands now, so a re-wrap changes only a row, and `get_blob` serves
  that header then the bucket's bytes from where the first header ended. A delete leaves a tombstone for good and removes the bytes from the bucket
  once it has committed. Requests to the bucket are signed with AWS Signature Version 4 (`src/s3.ts`): its secret key signs headers and nothing
  else, and its failures carry their HTTP status alone. `node apps/api/dist/blob-check.js` in the backend's container (`pnpm --filter @sylo/api
  blob-check` from a checkout) checks the bucket its `BLOB_*` variables name with a round trip, printing each step and a failure's status alone;
  with `BLOB_DIR` it first checks that the folder is there, writable by the process and on a file system that makes hard links, then makes the same
  round trip through it.
  The bucket is reached as a **volume** (`src/s3-volume.ts`, the `Volume` interface of `@sylo/protocol/volume`, which the home's blob folder
  implements too, `apps/edge/src/at-home/disk-volume.ts`): put, get with a range, head, delete, a paged listing and its space, each answering a typed
  result (`not_found`, `invalid_name`, `exists`, `range`, `digest_mismatch`, `too_large`, `full`, `rate_limited`, `unavailable`) instead of throwing,
  and sending a store only the sealed bytes, their length and SHA-256, `application/octet-stream` and `If-None-Match: *`, which makes a put
  create-only (a name is written once; a put of a taken name is `exists`). A volume's names have at most four segments, and a volume among several in
  one bucket takes only the names under its prefix. A blob row names its volume (`volume`, migration 0025, `cloud` for the bucket), a delete goes to
  the volume its row names, and a read of a row held by another volume fails like a failed bucket read (reported as `volume.not_held`). A person's
  own bucket, another computer's folder or a cloud drive are new implementations of that interface; every one runs the shared conformance suite
  (`@sylo/vectors/volume-conformance`). A local run or a standalone server may keep its blobs in a folder instead of a bucket (`BLOB_DIR`, `src/disk-volume.ts`, still the
  volume `cloud`): each object a file named by its name, readable by the backend's user alone. A put writes the bytes to a file of their own under
  the folder's `.incoming`, checks their length and SHA-256, syncs them, and links them in under their name, which the file system refuses when
  it is taken (`exists`); the folder holding the name is synced before the put answers, so no part of an object is ever seen under its name. A
  name has no dot, so none is a temporary file's, and a symlink on a name's path is refused. A folder that isn't there stops the start, and one
  that goes while serving (an unmounted disk) answers as a place that is away. The folder must be on a file system with hard links.
- **The Unlock Log** (`src/v1/unlock-log.ts`): appended one entry at a time in the transaction holding the user's row, each hashed by the core;
  the table refuses any change or removal of an entry. The backend's own entries are sealed by the core to the current epoch of `core`.
- **Quotas and caps** (rules 79 and 80) are counted from the stored rows in the write's own transaction.
- **Push tokens and notifications** (`src/v1/push.ts`, `src/push/`, rules 105 to 112): a device sets and removes its own token, on its
  registration, with its request proof; a token moves from any other registration that held it. `post_notify` sends each token of a listed
  device the kind's fixed alert, all at once (and the sealed notice's envelope to a token whose app said it opens one; a chat's alert goes only to a token whose app said it opens those): APNs over HTTP/2 with a provider token our `.p8` key signs (ES256, kept 50 minutes), FCM's HTTP v1
  API with an access token Google gives our service account for an assertion it signs (RS256, kept until a minute before it ends). Node's own
  `http2`, `crypto` and `fetch`, no SDK. A token the service calls dead is removed; a service without its variables sends nothing. Logs hold
  counts, codes and kinds, never a token.
- **Reports to the team** (`src/v1/feedback.ts`, rules 113 to 116): a reply of your Sylo's the person reports, with its text, or an issue
  with the app, with its build and a screenshot, stored as sent in `api.feedback` under a backend token alone (no proof, no account needed).
  20 a user each UTC day, counted in the transaction that holds the user's row; kept 90 days, and gone with the user. The team hears of each
  one by a `feedback.received` log line and, with `FEEDBACK_EMAIL_TO`, an email: its kind, a reply's reason and when, never a word of it.
  The review page reads them, marks them handled and answers them by email (`src/v1/feedback-review.ts`, rule 241): each read is recorded and
  logged with the reviewer, and an answer is one email at most for its form's id. How: [`docs/ops/feedback.md`](../../docs/ops/feedback.md).
- **Deleting an account** (`src/v1/deletion.ts`, `src/edge-purge.ts`, rules 117 to 126): `post_deletion` and `delete_deletion` take a request
  proof by a presence key alone, which the pipeline checks with the core needing one; the deletion keeps that proof, as sent, for every device
  to check. Once a deletion is recorded, and once a cancel has removed one, the person gets an email through the sign-in codes' sender
  (rule 126): when the account will be deleted, in UTC, and to tap Keep my account on any of their devices to keep it; or that it will no
  longer be deleted. Neither has a link, neither is waited on, and a retry that changes nothing sends none. Each minute's sweep runs the purge's pass: a due deletion is marked started (no cancel after that), its blobs' bytes leave the
  bucket, then one transaction deletes every row of the user's (the Unlock Log's trigger lets only that transaction, which names its user
  with `set_config('sylo.purging', ...)`, delete entries), records the account in `api.deleted_accounts`, and deletes the user, reading
  their email address first. Once that transaction commits, the person gets one email through the sign-in codes' sender (rule 126): their
  account and everything in it were deleted, when, in UTC, and that signing up again with the address starts a new, empty account. The
  purge never waits on that send, and as the transaction runs once, it goes once at most (`deletion.notice` logs which email it was and how
  its send ended, never the address). Then the
  edge is asked to wipe the person's objects with a purge token, a session token whose `aud` is `purge`, for a minute, until it answers 200;
  the purged user's id is kept with the account only until then. A genesis of a deleted account is refused `account_deleted`. Logs name
  the user id and counts, never the proof, an account, a device or an address.
- **The recovery wrap** (`src/v1/ark-wraps.ts`, rules 95 to 97): one row per user, the account root key sealed to the person's recovery words.
  `put_ark_wrap`, with a listed device's request proof, replaces it in one statement while the chain commits no recovery key; from the first
  head that carries `recovery`, a wrap is stored only with the bundle head that names it, in the one `post_bundle_head` request, and a stored
  rotation head deletes a wrap it doesn't name (rules 96 and 196); `get_ark_wrap` serves it to any session of the account, as a
  device joining with the words has no proof to give. The core decodes it and gives its id; the backend checks that its context names the
  account and that it is authenticated, and can't tell whom it is sealed to.
- **Host requests and home accounts** (`src/v1/host.ts`, rules 157 to 167): a person whose Sylo lives on their own computer has a home head
  as their newest head, and the computer's keeper signs the requests its Sylo makes here with the home device's background key, a request proof
  in `Sylo-Host-Proof` beside `Sylo-Account`, `Sylo-Time` and `Sylo-Nonce`. Its headers, time, account, proof form and nonce are checked
  before the body is read; then the proof against the stored chain and the body's digest, and its device against the newest head's home
  device (`not_the_home`). Before that head is stored, a move statement in `Sylo-Move`, verified by the core, binds it to the device it moves
  the Sylo to, for the chain, the records left and a package's read alone. A host request acts as a device on the few routes rule 159 lists,
  with no intent, budget or log entry; its Unlock Log entries are written as `host` and counted in the service callers' cap. For a home
  account the edge's key, which only relays for it, is refused `home_account` on every route that takes an intent (a package's read and delete
  aside), on `post_intent` and on `post_notify`; the apps on the Sylo's scopes (the vault and the packages aside), which they reach through
  the channel; the computer on puts, re-wraps and vault changes; and deposits, which the head that names a home deletes in its own
  transaction. Packages (`pkg-<package>-<part>` and `pkg-<package>-m`) are blobs of their own, a part's header read with no key and its
  context checked, a manifest's signer checked and its signature left to the importer, counted in the one quota. Logs name a host request by
  its route, status and the caller kind `host`, never the proof, the nonce or the device.

## Pairings and the device list

A new device or a browser joins an account through one of its full devices (rules 127 to 142; `src/v1/pairings.ts`, `src/v1/devices.ts`).

- **The relay.** The pairing routes keep a pairing for minutes in `api.pairings`: its shares and boxes as the bytes that came, the place as
  its token's country, region and city, and the joiner's ticket only as its SHA-256. Every request is decided by the spec's `pairing_step`
  (`@sylo/protocol/api/pairing`) over the stored pairing under its row lock, so one responder answers and one poll claims, and a request sent
  again with its body (matched by the body's SHA-256) is answered as the first time. A pairing past its time is answered as none, and the
  minute's sweep deletes it; the ids taken are kept a day in `api.pairing_ids`. Lookups are drawn at random under one advisory lock, among
  those no unexpired pairing holds.
- **Joiners** carry no credential, so the pipeline routes their requests to the pairing routes' own handlers, with no user. Their limit
  counts by source address (`CLIENT_ADDRESS_HEADER`, under "Environment"), in this process's memory for a minute: 30 requests, a
  lookup that finds nothing counting 5. An app user's lookups are refused once 10 found nothing in a minute. Both answer `rate_limited` with
  `Retry-After`, and hold only while the backend runs one instance.
- **Place tokens** are checked by the core (`verify_place`) under the edge's service keys alone, never the key-release Worker's.
- **The claim.** The first poll that finds a pairing approved makes its session, whose secret is the HMAC-SHA-256 of the joiner's ticket
  over the pairing's id, so a later poll answers the same session and the backend still keeps only the secret's hash. A device's session is
  one as a sign-in gives, tied to the device the approval named; a browser's is a companion session, bound to its grant and ending with it,
  whose backend token only `post_feedback` takes and whose tokens name the grant (`grant`, which a verifier takes only when it says it
  takes companions). On a standalone server a user whose address the list no longer holds gets none: the pairing is claimed with no
  session, and a later poll ends the session an earlier claim gave and answers none ("A standalone server", below).
- **Approving.** A device's approval records the device, when, and by which device (`api.joins`), for its registration to come; a browser's
  checks the grant as a web intent through the core, registers it as `post_intent` does, needs its deposit held, and makes its login record
  (`api.logins`), `by` the device whose key signed the grant, as the chain lists it, whose removal ends it. Then every listed device's push token gets the `login` or `device` notice.
  On a standalone server an approval by a user whose address the list no longer holds is refused `unauthenticated` before any of this, and the
  session it came with is ended, as a renewal ends one.
- **The device list.** Each registration keeps its last use to the hour, from the app requests of the session it came with (a session is
  tied to the device it first registers); `get_devices` adds that, how the device joined, and the logins, an ended one for 30 days (a grant
  whose time is up shows as `expired`). A recorded cancel naming a grant ends its companion session and its login (`cancelled`); a stored head
  that drops a device removes its registration and push token and ends its sessions and the logins it approved (`removed`); a companion
  session's sign-out ends its login (`signed-out`).
- **Logs** name a pairing by its kind and state alone, beside the route, status and code: never its id, lookup, shares, boxes, ticket,
  place, grant, session, tokens or a source address.

## Plans

Each user is on one plan, `free` until billing or a maintainer sets another (backend API spec, rule 174). `get_plan` reads it for the edge and a home's
keeper with no intent. Billing is the commercial edition's ("Running it"): it writes `plus` and `pro` from Stripe's state alone. In the open edition
every `/billing` path is a 404 and a plan moves only by hand. `max` is a maintainer's and billing never moves it.

A maintainer sets `max` (or fixes a plan by hand) in the database, by the person's sign-in address or a dev user's name:

```sql
UPDATE api.users SET plan = 'max' WHERE email = lower('person@example.com');
UPDATE api.users SET plan = 'max' WHERE dev_name = 'dev-me';
SELECT coalesce(email, dev_name) AS who, plan FROM api.users WHERE plan <> 'free';
```

Each `UPDATE` should say `UPDATE 1`; `UPDATE 0` means no such user. `plan` is `free`, `plus`, `pro` or `max`, and the column refuses anything else. The
storage limit moves at once (rule 79), but on a standalone server, where no plan bounds storage. A person's Sylo picks up the plan when a session
opens, and within 5 minutes while it does paid work. Lowering a
plan deletes nothing: a person past the new limit can't grow what they hold, and can still delete. While billing is on, a hand-set `plus` or `pro` is put
back by the next sync of an account that has a Stripe customer; one without a customer keeps it.

## The crypto core

The service signature (rule 15), bundle heads (rules 21 and 22), request proofs (rule 86), intents (rules 26 and 27), activation requests (rule 83),
cancel statements (rule 87) and envelope headers (rule 35) are checked by the Rust crypto core, as WebAssembly, through `@sylo/crypto`
(`crypto/wasm`), which also hashes Unlock Log entries and seals the backend's own: `src/core.ts` is the interface, `src/core-wasm.ts` the adapter
and the only file that calls `@sylo/crypto`, one instance of the release build for the process, since these checks hold no person's keys. TypeScript
runs no Sylo protocol crypto. A blob too large for one call is decoded from its first 4096 bytes and its whole length (`decodeEnvelopeHeader`),
and a package part's header is read and held to the part its id names the same way (`decodePackagePartHeader`); the
backend reads a stored blob's first payload bytes from the bucket to check a re-wrap's header the same way. The process won't start without the
module, nor with the test build, nor with a core made for another environment than the one it checks under, nor with an Ed25519 public key in
`SERVICE_KEYS`, `SESSION_TOKEN_KEYS` or `DEV_SIGN_IN_KEYS` that the core's own check refuses: the instance is that environment's verifier, so in
production, and on a standalone server checking under production, it refuses every chain that lists a dev device, when it opens one and when it
extends one. Every chain is pinned to the backend's own record of it (its user's account, and its
newest stored head). A chain goes into the core head by head, letting other requests run between heads, so no call and no turn of the event loop
holds more than one head's work. A broken contract inside the core (a call it can't serve) ends that instance and wipes its memory: the adapter
replaces it at once, the request fails as `internal`, and the chains it held are opened again on their next use.

**A root key rotation** (`src/v1/bundle.ts`, rules 195 to 202): a `!rotate` head is checked by the core like any other, with its statements, and
`post_bundle_head` checks in rule 22's order from 1.52: the chain with the head, a wrap named without committing `recovery`, the hold, the
wrap, the caps. The hold (`api.users.chain_held`) starts when a head that carries an authority loses to plain heads of the last 5 minutes, and
for 5 minutes only heads that carry an authority are stored. The caps count from the newest rotation head, and the last of each is kept for
heads that carry an authority on a chain with a trusted signer. When a rotation head is first stored, the posting session's registration
moves to the kept device's id with that one session, every device the head before listed is removed as rule 140 says (the kept device's earlier
id among them, so its other sessions and the logins it signed end), and `api.users.chain_rotated` keeps when: an epoch older than
a scope's rotation epoch takes a write for 2 minutes more, and never after (`src/v1/epochs.ts`, rule 201). The backend can refuse or hold
back a rotation; it holds no trusted signer, so it can't make one. A head with no statement is refused for the hold, the wrap or the caps before
the held chain is asked, so such a refusal opens no chain again; the hold's own check is bounded by session (`HoldChecks`). No route here is
rate-limited per user, and the edge's cancel route checks nothing itself: each object guards its own fetch of this chain (rule 202).

**Held chains** (`src/v1/chains.ts`): the core holds users' chains between requests (chains are public data), so a new head is checked alone
against the chain it extends (rule 21 allows it) and a request proof against the chain as held. Each use checks the held chain against the
newest stored head, extends it with heads stored since, and opens it again from the database on any other difference; uses of one user's chain
take turns. A request proof's form, time and nonce are checked before its chain is read, so a proof that can't pass opens none. The cache
weighs each chain by its stored heads' bytes (2.5 times them, and 16 KiB: above the most the core was measured to keep for one) and drops
the least recently used past 256 MiB or 1,000 chains, never one a use holds. The core's memory never shrinks, so past 1 GiB it replaces its
instance at the next moment no use runs, at most once every 10 minutes; the cache's budget keeps it well under that. A user's chain takes at
most 1,000 heads and 16 MiB of stored heads (`quota_exceeded`); a head stays the spec's 2 MiB at most.

`pnpm build:wasm` builds the module for local runs and the tests, once the crate gates (`pnpm gates:rust`) have passed. The image builds it in a
stage of its own with the Rust `crypto/rust-toolchain.toml` pins: the crate gates (the allowlist and release age, cargo-deny, cargo-vet and its
policy), then `tools/ci/rust.sh wasm shipped` when Railway's `RAILWAY_ENVIRONMENT_NAME` and the service's `SYLO_ENV` are both `staging`, and
`wasm release` for any other build, which runs the release guard first. The guard refuses while a shipped crate stands on a cargo-vet exemption
that `crypto/supply-chain/accepted-exemptions.toml` doesn't list, or the list holds an entry nothing stands on, so a production image builds
only on exemptions accepted there. The image build trusts `imports.lock` as committed; the check of it against the published audit sets is
`tools/ci/rust.sh guard`'s, which a production deploy runs first (`crypto/README.md`, "What runs where").
The build refuses a `RUSTUP_TOOLCHAIN` in its environment, which would replace the pinned
toolchain and isn't in the gates' stamp.

The backend's own tests use a stand-in for the core (`src/test/fake-core.ts`) where they test what the backend does around it; the tests of
sealed data and the Unlock Log (`src/v1/records.test.ts`, `blobs.test.ts`, `unlock-log.test.ts`) run a dev device and a Durable Object's
activation through the real module (`src/test/sylo.ts`); the vector runners (`src/v1/vectors.test.ts`, `src/v1/core-vectors.test.ts`) run the
specs' cases through the real module.

## A standalone server

`SYLO_ENV=standalone` runs the backend as a server a person runs by themselves, beside its edge, with nothing of ours behind it (backend API
spec, rule 228). It checks every signature, chain and proof under `production`, which the apps a store ships sign as, or under `staging` where
`STANDALONE_ENVIRONMENT` names it, for testing with staging's builds; its session and purge tokens name `standalone`, so its own edge, which runs
as `standalone` too, takes them and no other deployment's edge does. Otherwise it is held as production is: no dev sign-in, review sign-in or test
pairs, the 7-day deletion wait, app origins named in full, one APNs app, no stored test storage limit read. It also differs from production in
what it has of ours, which is nothing:

- **Its server's identity.** The server has an identity key, which its edge alone holds (crypto objects spec, rule 368), and the backend is given
  its key id alone, `SERVER_KEY_ID`, a public value: its crypto core is made for that server, so it takes only an account whose chain's `!server`
  names it, and refuses any other, an account of Sylo's own with none among them, as `bundle_refused` with `wrong_server` (crypto objects spec,
  rule 367). The backend never holds the key: an app checks the server's proof at the edge's own route (crypto objects spec, rule 370).
  `pnpm --filter @sylo/api server-key new` makes such a key with the core and writes it to a pipe, and `server-key public` reads a kept key's
  public parts from its seed on stdin; a server's image runs both as the edge's user, never the backend's. Before its image makes a key for a database
  of the person's own, it runs `node dist/server-database.js` (`pnpm --filter @sylo/api server-database`) as the backend's user: it reads the
  `DATABASE_*` variables alone, as a start reads them, connects with the backend's own client settings and prints one line of JSON, whether the
  backend's migrations already ran there (`used`, with the version) or not (`new`), or why it couldn't tell (`unreachable`, `refused` with the
  SQLSTATE, `misconfigured` with the variables), by codes alone, never an address, a user, a password or one of pg's messages.
- **No key set.** It carries no key-release key set and refuses `KEYRELEASE_KEY_SET`, so every receipt is refused, as on a backend whose
  environment has none yet.
- **No error tracker.** It refuses `GLITCHTIP_DSN`: its errors stay in its own log.
- **No billing.** It runs the open edition; the commercial entry refuses to start under it (`config.invalid` naming `SYLO_ENV`). A plan moves by
  hand, as "Plans" says, and no plan bounds its storage: the disk is the limit (rule 79).
- **Its own disk and front door.** It may keep blobs in a folder on its own volume (`BLOB_DIR`), and it counts a requester by the connection's
  own address unless `CLIENT_ADDRESS_HEADER` names the header its front door overwrites on every request (rule 127). A server behind a front door
  (a reverse proxy, a tunnel) **must** name that header and be reachable through the front door alone: with none named, every request comes from
  the front door's own address, so everyone shares one source, and a stranger's asks, unlisted addresses' included, use up the source's four codes
  an hour and keep the owner from getting one until the hour has passed. The start line's `source` says which it counts by: `connection` or
  `header`.
- **Who may sign in.** `ALLOWED_EMAILS` lists the addresses that may sign in, and registration is otherwise closed. An address not on it is
  answered at `POST /auth/email/start` as a listed one is, with a challenge: its ask meets the same limits and counts against its source and the
  address itself, in memory, as any ask does, so it meets `rate_limited` on the same ask as a listed one, with the same wait; nothing is kept, sent
  or printed for it, and the output gets one content-free `auth.unlisted` line (`at: "start"`). Its challenge is one AES block under
  `UNLISTED_CHALLENGE_KEY` holding the millisecond it was made (`src/auth/allowlist.ts`), so a code tried for it is answered as one tried for a
  row: `wrong_code` until that millisecond's 10 minutes are up, the fifth wrong one the last, then `code_expired`, across a restart too. Its wrong
  codes are counted in memory, at most 40,000 challenges' at once (the first tried dropped past that); the limits' counts hold at most 10,000
  sources and 10,000 addresses a window, the first counted dropped past that. A verify for an address taken off the list after its start is refused `wrong_code` too, and
  makes no user. Before it serves anything, its start ends every live session of a user whose address the list doesn't hold, of every kind, as
  a renewal ends one (`endUnlistedAtStart`, `src/auth/allowlist.ts`), and says how many in one `auth.unlisted_ended` line (`sessions`, a count).
  The list changes only at a start, so from the restart that applies a shorter list each token of that person's is refused (`unauthenticated`),
  and a later start that lists the address again brings none of their sessions back. `POST /auth/token` ends such a session too, and a pairing,
  whose session is a sign-in's, holds that user to the same: their approval is refused and ends its session, and their new device's claim gets
  no session (`unlistedAtPairing`, `src/auth/sessions.ts`). The list decides who has an account on the server, and nothing their Sylo does.

  What holds is that the start's and the verify's answers are the same for a listed and an unlisted address, refusals and waits included. These
  still tell them apart, each at a cost: the time an answer takes, as a listed address's start writes a row and, with a sender, sends an email;
  the database's 10 codes a day for a listed address, which refuse it `rate_limited` with no `Retry-After` once the counts in memory start afresh
  (at midnight UTC, or a restart); a sender that refuses an address (`email_failed`); the backend's own hour and day, which count listed
  addresses' codes alone; and a restart, or 40,000 other unlisted challenges tried within one's 10 minutes, which forget that one's wrong codes.
- **The printed code.** With no mail sender set (`CLOUDFLARE_EMAIL_TOKEN` unset), a listed address's sign-in code is written to standard error as
  one plain line, outside the structured log on standard output and never to an error tracker:

  ```
  Sylo sign-in code for person@example.com: BCDF-GHJK (it works once, for 10 minutes)
  ```

  It is the one place a log of this backend holds an address or a code (`src/auth/printed-codes.ts`). No other email goes without a sender. Anyone
  who can read the container's output, a log driver that ships it elsewhere included, can sign in as any listed address while the code is live.
  No other deployment can print a code: the printer is made only from the settings `loadConfig` makes for `standalone`.

## Environment

Read once at start (`src/config.ts`); a missing or bad variable stops the process with a `config.invalid` line naming the variables, never
their values. Both editions read those below; the commercial edition reads its own too (`COUNTS_*` and `STRIPE_*`, which its README lists), and the
open edition, which the image's default command starts, refuses to start, serving or migrating, where any of those `COUNTS_*` and `STRIPE_*` variables is set (`config.invalid` naming each).

| Variable | Required | Meaning |
|---|---|---|
| `SYLO_ENV` | yes | `local`, `staging`, `production` or `standalone`, a server a person runs by themselves ("A standalone server") |
| `STANDALONE_ENVIRONMENT` | no | On a standalone server, the environment it checks every signature, chain and proof under: `production` when unset, which the apps a store ships sign as, or `staging`, for testing with staging's builds. Any other value, an empty one included, refuses the start, and so does the variable under any other `SYLO_ENV` |
| `ALLOWED_EMAILS` | with `standalone` | Who may sign in to a standalone server: 1 to 64 addresses the sign-in form takes, comma-separated, in any case (matched lower-cased). Required there and refused under any other `SYLO_ENV`; a refusal names the variable, never an address |
| `UNLISTED_CHALLENGE_KEY` | with `standalone` | The key a standalone server makes its challenges for addresses off its list under: 32 bytes in lowercase hex, secret, which the server's image makes when its volume lacks it and keeps (`unlisted.env`). Required there and refused under any other `SYLO_ENV`; a refusal names the variable, never the value; empty counts as unset |
| `SERVER_KEY_ID` | with `standalone` | The key id of the server's identity key, base64url of 32 bytes, as the server made it (`server-key`): its crypto core is made for that server, so it takes only accounts made for it. Public; the key itself is the edge's alone. Required there and refused under any other `SYLO_ENV`, whose core would then refuse every account of Sylo's own; empty counts as unset |
| `SYLO_EDITION` | no | The edition the deployment runs, `commercial` or `open`: it must be the one the process's entry starts ("Running it"), or the process refuses to serve or migrate (`config.invalid` naming `SYLO_EDITION`), so a start command naming the wrong entry fails its deploy. A value that is neither, an empty one included, is refused too. Unset, the open edition starts and the commercial entry refuses, so a commercial deployment always sets it |
| `DATABASE_URL` | yes | `postgres://user:password@host:port/database`, with no TLS parameters. A host percent-encoded from a `/` is the folder of Postgres's unix socket, as libpq writes it (`postgres://user:password@%2Frun%2Fpostgresql/database`), which takes `DATABASE_TLS=off` |
| `DATABASE_MIGRATOR_URL` | no | The login `migrate` connects as, in the same form: the one that owns the schema, where `DATABASE_URL` names a login that holds only the backend's role `api_app` ("Migrations"). The other `DATABASE_*` variables hold for both. Unset or empty, `migrate` connects as `DATABASE_URL`. Serving never reads it |
| `DATABASE_TLS` | yes | `verify` (the server's certificate must check out) or `off` (only on a network that already encrypts, such as Railway's private network) |
| `DATABASE_CA_CERT` | no | The PEM certificate to verify the server against, with `DATABASE_TLS=verify` |
| `DATABASE_POOL_MAX` | no | Connections per instance, 1 to 100; 10 by default |
| `GLITCHTIP_DSN` | no | The DSN errors go to; unset, nothing is reported. Only a DSN for exactly `GLITCHTIP_HOST` is taken; in production, only `errors.sylo.im`. Refused on a standalone server, which reports to no tracker |
| `GLITCHTIP_HOST` | no | Outside production, the one host the DSN may name: this environment's GlitchTip, a reference set in `.railway/railway.ts` |
| `SESSION_TOKEN_KEY` | yes | Secret, sealed: `<key name>:<base64url of the 32-byte Ed25519 private key>` that signs session tokens |
| `SESSION_TOKEN_KEYS` | yes | The public keys session tokens may name: a JSON object from 1 or 2 key names to base64url of each 32-byte public key, canonical, a point of the curve and of no small order, `SESSION_TOKEN_KEY`'s among them. The edge's `SESSION_TOKEN_KEYS` holds the same |
| `SERVICE_KEYS` | yes | The edge's service public keys (rule 14): a JSON object from 1 to 4 key names to base64url of each 32-byte Ed25519 public key, canonical, a point of the curve and of no small order, from `pnpm --filter @sylo/api service-key` |
| `KEYRELEASE_SERVICE_KEYS` | no | The key-release Worker's service public keys (rule 104), as `SERVICE_KEYS` holds the edge's: a JSON object from 0 to 4 key names, none of them a name `SERVICE_KEYS` uses and no key one it holds (the backend refuses to start otherwise), from `pnpm --filter @sylo/tools keyrelease-secret service-key`. A key here makes only key-release requests: `get_bundle` and `get_deposit`. Unset, none |
| `REVIEW_SERVICE_KEYS` | no | The review page's service public keys (rule 180), as `SERVICE_KEYS` holds the edge's: a JSON object from 0 to 4 key names, none of them a name `SERVICE_KEYS` or `KEYRELEASE_SERVICE_KEYS` uses and no key one they hold under any name (the backend refuses to start otherwise). A key here makes only the review routes (rule 180's, and rule 241's for the reports to the team), naming no account. Unset, the deployment has no review page, and every review route is refused `caller_not_allowed`. Needs `REVIEW_PAGE_URL`. The same in lab and in the default mode |
| `REVIEW_PAGE_URL` | with `REVIEW_SERVICE_KEYS` | The review page's origin (`https://review.staging.sylo.im`; http, to this machine alone, only where `SYLO_ENV` is `local`), whose lists each report's notice links to (rule 116). Required when `REVIEW_SERVICE_KEYS` holds a key, refused when it holds none; empty counts as unset |
| `SLACK_SERVICE_KEYS` | no | The Slack gateway's service public keys (rule 216), as `SERVICE_KEYS` holds the edge's: a JSON object from 0 to 4 key names, none of them a name `SERVICE_KEYS`, `KEYRELEASE_SERVICE_KEYS` or `REVIEW_SERVICE_KEYS` uses and no key one they hold under any name (the backend refuses to start otherwise). A key here makes only the Slack routes (the install record's), naming no account. Unset, the deployment has no Slack gateway, and every Slack route is refused `caller_not_allowed`. The edge's `SLACK_SERVICE_KEY` is its private half |
| `MULTIPLAYER_TERMS_VERSION` | no | The multiplayer terms version (the people spec, rule 15): the earliest Terms version, a date `YYYY-MM-DD`, carrying the line on abuse between people. `get_standing` answers it as `required`, `put_terms` refuses a version later than both it and the request's day in UTC (so Terms published after it are recorded from the day they apply), and the invite routes refuse an account whose recorded terms are older or missing. Unset or empty, the deployment names none, `put_terms` refuses a version later than the day in UTC, and the invite routes refuse every account. Set it to a version dated no earlier than the day it is set: a record made while none was named may be dated up to that day, and would meet an earlier version without its Terms being accepted |
| `PEOPLE_TEST_PAIRS` | no | The deployment's test pairs (rule 207; the people spec, rule 38): at most 64 pairs of account ids, written `a:b,c:d`, each side an account id in base64url. The two accounts of a pair are related for `get_person`, and `get_people_self` tells each the other as `test_peers`. Refused in production and on a standalone server, which never start with any; refused anywhere in another form, with an account paired with itself or a pair named twice. Empty counts as unset |
| `KEYRELEASE_KEY_SET` | local only | The key-release Worker's public keys receipts are checked with (key release spec, rule 4's text form, `env` `local`), as `pnpm --filter @sylo/tools keyrelease-secret master --env local` prints them. Staging's and production's are built in (`@sylo/protocol/keyrelease/key-set`), and those deployments refuse the variable; a standalone server carries none and refuses it too. Unset, every receipt is refused |
| `DEV_SIGN_IN_KEYS` | no | Dev users' sign-in public keys, a JSON object from dev name to base64url of each key; refused in production and on a standalone server, and needs the backend's origin |
| `REVIEW_LOGIN` | no | Staging and production only: `address:code`, the address in lower case and its six-digit code, for the store reviewers' account. `POST /auth/email/start` for that address makes a challenge that code answers, and sends no email; the attempts and the expiry apply as for any address, and its wrong codes are also counted over all its challenges, which pauses its sign-in at ten in an hour. On production the address must be at production's own domain. Refused in any other environment; unset, nothing changes. A secret: Railway's variable, never in the repository or a log (`docs/ops/secrets.md`, "Review sign-in") |
| `FIREBASE_PROJECT_ID` | no | The Firebase project whose ID tokens `/auth/phone` takes: not a secret. Unset, it answers `phone_unavailable` |
| `PUBLIC_ORIGIN` | no | The backend's own origin as devices address it (`https://...`, or `http://` on loopback), which a dev sign-in signs. Unset, Railway's `RAILWAY_PUBLIC_DOMAIN` (the address it generated) gives `https://<it>` |
| `CLOUDFLARE_EMAIL_TOKEN` | no | Secret, sealed: a Cloudflare API token with only Email Sending: Edit, on our account, that sends sign-in codes, reports' notices to the team, and a deletion's notices and confirmation to the account's address. Unset, email sign-in answers `email_unavailable` (a standalone server prints the code instead), and none of those emails goes |
| `CLOUDFLARE_ACCOUNT_ID` | with `CLOUDFLARE_EMAIL_TOKEN` | The Cloudflare account the token sends through: its 32 lower-case hex digits |
| `EMAIL_FROM` | with `CLOUDFLARE_EMAIL_TOKEN` | `Name <address>` the codes come from, on a domain onboarded for Email Sending on that account |
| `FEEDBACK_EMAIL_TO` | no | The team's addresses (`address@domain`, comma-separated, up to 10, no names) that each report's notice goes to, from `EMAIL_FROM`, as one email to them all: its kind, a reply's reason and when, nothing it says. Needs `CLOUDFLARE_EMAIL_TOKEN`. Unset, only the `feedback.received` log line says a report came |
| `BLOB_ENDPOINT` | with the bucket | The bucket's S3 endpoint, `https://` and a host: for Cloudflare R2 in a jurisdiction, `https://<account id>.<jurisdiction>.r2.cloudflarestorage.com` (staging: `eu`; production: `us`). The five `BLOB_*` variables come together or not at all; unset, the blob routes answer 503 |
| `BLOB_BUCKET` | with the bucket | The bucket's name |
| `BLOB_REGION` | with the bucket | The region its requests are signed for: `auto` for R2 |
| `BLOB_ACCESS_KEY_ID` | with the bucket | The bucket's access key id |
| `BLOB_SECRET_ACCESS_KEY` | with the bucket | Secret, sealed: the key that signs requests to the bucket |
| `BLOB_URL_STYLE` | no | `path` (the bucket as the path's first segment, the default, which R2's endpoint takes) or `virtual` (as the host's first label) |
| `BLOB_DIR` | no | Only where `SYLO_ENV` is `local` or `standalone`: the absolute path of a folder blobs are kept in instead of a bucket, which must be there when the process starts (it refuses to start otherwise). Never beside the five bucket variables, and refused on staging and production, whose disk is lost at the next deploy (`config.invalid` naming `BLOB_DIR`). Empty counts as unset |
| `APNS_KEY` | no | Secret, sealed: the text of the APNs authentication key (the `.p8` file Apple gave, an EC P-256 private key in PEM). `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID` come together or not at all; unset, no notification goes to APNs, and devices' APNs tokens are kept all the same |
| `APNS_KEY_ID` | with `APNS_KEY` | The key's 10-character Key ID |
| `APNS_TEAM_ID` | with `APNS_KEY` | The Apple team's 10-character Team ID |
| `APNS_TOPIC` | no | The bundle id of the iOS app a push token is for when its device named none, which a notification to it names as its topic: `im.sylo.app` unless set |
| `APNS_TOPICS` | no | The other iOS apps this deployment's devices may be, comma-separated bundle ids, up to 8 (`im.sylo.app.staging,im.sylo.app.dev` on staging): a device names its app with its token and gets its notifications under it, and a token for an app not listed is refused. Production and a standalone server send to `APNS_TOPIC`'s app alone and refuse to start with another |
| `FCM_SERVICE_ACCOUNT` | no | Secret, sealed: the whole JSON key file of the Google service account FCM sends as, in the Firebase project the Android app belongs to. Unset, no notification goes to FCM |
| `APP_ORIGINS` | no | The origins a browser or the desktop app's window may call from, comma-separated, up to 32: each `https://` and a host (`http://` only on this machine, such as `http://localhost:8081`), `https://*.` and a domain, for any one label in front of it (`https://*.app.example.com`), or the desktop window's `tauri://localhost` (macOS and Linux; on Windows it's `https://tauri.localhost`). Never a bare `*`; production and a standalone server take only `https://` origins and `tauri://localhost`, each named in full. Unset, none |
| `DELETION_WAIT_MINUTES` | no | How long a deletion waits before the purge (rule 113), in minutes: 1 to 10080. 10080 (7 days) unless set, and production and a standalone server take no other, so set it only on staging or locally, to try a deletion without waiting a week |
| `EDGE_URL` | on staging, production and standalone | The edge Worker's origin (`https://...`, or `http://` on loopback, which every deployment takes, a standalone server's edge in the same container among them), whose `edge_purge` the purge calls with a purge token to wipe a deleted account's Sylo and key-release object (rule 118): `https://edge.staging.sylo.im` on staging. Staging, production and a standalone server refuse to start without it (`config.invalid` naming `EDGE_URL`); unset in a local run, those wipes wait, retried each minute, until it is set |
| `PORT` | no | 8080 by default; Railway sets it |
| `HOST` | no | `::` by default (IPv6 and IPv4) |
| `CLIENT_ADDRESS_HEADER` | no | The header a front door in front of the backend writes the requester's address into on every request: the source address that the limits on sign-in codes, joiners (rule 127) and code checks count by (`src/client-address.ts`). Unset, `x-real-ip` on staging and production, which Railway's proxy writes, and the connection's own address everywhere else, a standalone server included; empty, the connection's own address; a name (letters, digits and hyphens), that header. A request that doesn't carry it exactly once, holding one IP address, counts by its connection's address. Name a header only behind a front door that overwrites it on every request and is the only way in: a header the asker can send is a new source of their choosing with every request. Behind a front door with none named, every request counts as the front door's own address, so its limits are everyone's: on a standalone server a stranger's asks for codes, unlisted addresses' included, then use up the one source's count and keep the owner from signing in until it clears, so a server behind a front door must name its header. The start line says `source: connection` or `source: header` |

## Run it locally

It needs the crypto core's module (`pnpm build:wasm` at the root, once the crate gates have passed: [`README.md`](../../README.md#set-up)),
which the process won't start without, and an empty Postgres 18 database it can make its schema in. `dev`, `migrate` and `blob-check`
read the variables above from `apps/api/.env` when it's there (Node's `--env-file-if-exists`), which git ignores; a variable set in your shell
wins over the file. Copy [`.env.example`](.env.example) to `.env`: it holds a local run's settings,

```
SYLO_ENV=local
DATABASE_URL=postgres://sylo:sylo@127.0.0.1:5432/sylo
DATABASE_TLS=off
PUBLIC_ORIGIN=http://127.0.0.1:8080
APP_ORIGINS=http://localhost:8081
```

with `DATABASE_URL` set to your own database, and leaves empty the keys made for it, which hold nothing but a local run's test data:

- `pnpm --filter @sylo/api session-key <name>`: its `private` is `SESSION_TOKEN_KEY`, and its `public`, as JSON, is `SESSION_TOKEN_KEYS`, here
  and in the edge's `.dev.vars`.
- `pnpm --filter @sylo/api service-key <name>`: its `public`, as JSON, is `SERVICE_KEYS`, and its `private` the edge's `EDGE_SERVICE_KEY`.
- `pnpm --filter @sylo/chat dev-key --env local <dev user>...` prints `DEV_SIGN_IN_KEYS`, the dev users' public keys, which need
  `PUBLIC_ORIGIN`.

The two key tools write one line of JSON and refuse a terminal: read it into a variable and write its halves into `.env` and the edge's
`.dev.vars` from there, never to the screen. Then
`pnpm --filter @sylo/api migrate`, and `pnpm --filter @sylo/api dev` serves on port 8080 (`GET /health` answers `ok`). With the edge's
`.dev.vars` pointing at it ([`apps/edge/README.md`](../edge/README.md#run-it-locally)), `pnpm chat --api http://127.0.0.1:8080` signs a dev
user in, enrolls the terminal as the account's first device, and reaches that account's sealed Sylo. Email sign-in, blobs and the phone
check stay off until their variables are set, as above.

## Running it

`node src/main.ts` serves (`pnpm --filter @sylo/api dev`); `node src/main.ts migrate` applies the migrations and exits
(`pnpm --filter @sylo/api migrate`). Serving never migrates: a deploy runs `migrate` once as its pre-deploy step, so replicas never race each
other's DDL. An entry hands its edition to the one process (`src/run.ts`): `src/main.ts`, the image's default command, starts the open edition,
and `src/commercial/main.ts` the commercial one, which a deployment of it names as its start command and pre-deploy step. The commercial edition
(billing through Stripe, its own limits on sending sign-in codes, the counts roll-up) is the folder `src/commercial/`, with its own README; nothing
outside it loads it, so the open edition builds, runs and tests without it, and the public copy of this repository leaves it out. `server.listening`
names the edition (`edition`). Logs are one JSON line per event on stdout, content-free: a `request` line for each request to the spec's routes holds its
route, caller, user id, status, code and duration (and a pairing's kind and state), never a header, a body, a token or an account id. A sweep each
minute forgets nonces and sign-in codes nothing can use any more, and the pairings past their time; on its first minute and every hour after,
it also forgets intents and sessions that ended more than a day ago, deposits whose intent ended, reports kept 90 days, peer cards, lines and talk cards replaced 90 days ago (rules 205, 209 and 236), pairing ids taken a day
ago, logins that ended 30 days ago and the billing limits' counts (`api.billing_counts`) of the hours before the previous one, in batches of 5000
rows, and logs only how many went (`sweep.ended`).

Errors go to our own GlitchTip, content-free (`src/error-reports.ts`, with the scrubber in `packages/diagnostics`): a failed request, a
failed migration and a fatal error each send an event with the error's class, frames and code, tagged `component: api` and the `site`, and
nothing from the request or the error's text. The release is the deployed commit, which the deploy writes into the image (`dist/RELEASE`).

On SIGTERM it answers health checks with `draining`, stops taking connections, gives requests in flight 10 s, then closes the pool. Keep the
host's wait before SIGKILL longer than that (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS`).

The image: `docker build -f apps/api/Dockerfile .` from the repository root. It holds the compiled JavaScript, the migrations and the
production dependencies, and runs as `node` with code generation from strings and `__proto__` disabled.

## Migrations

Files in `migrations/` named `NNNN_snake_case.sql`, numbered from `0001` with no gaps, applied in order by `src/db/migrate.ts`:

- **Forward only.** A merged file is never edited, renamed or deleted; the runner stores each file's SHA-256 and refuses to start when one
  changed, or when the database has a version the build doesn't know.
- **One transaction per file,** with its row in `api.schema_migrations`. A file whose first line is `-- sylo:no-transaction` holds `SET`
  lines and one `CONCURRENTLY` statement, run outside a transaction; afterwards the runner refuses an invalid index left by a failed build.
- **Timeouts first:** every file starts with `SET lock_timeout` and `SET statement_timeout` (a test checks).
- **One runner at a time:** a session advisory lock makes runners that start together wait for each other, so each file runs once.
- **Expand, then contract:** the code running during a deploy is older than the schema, so a migration only adds what that code can ignore.
- **Two logins, where a deployment wants them.** Migration 0052 makes `api_app`, the role serving needs: it reads and writes rows in `api` and
  changes nothing of the schema, nor `api.schema_migrations`; it bypasses no row security; and its sessions end a statement after 30 s,
  but never an idle transaction, as an upload holds one open. It has no login until an operator gives it a password. `DATABASE_URL` then names `api_app`, and
  `DATABASE_MIGRATOR_URL` the login that has run the migrations so far: it owns the tables, and what a later migration makes reaches `api_app` only when
  that same login makes it. With `DATABASE_MIGRATOR_URL` unset, one login does both, as before. The tests' backends always run as `api_app`, so code
  that needs more than rows fails there.

## Tests

`pnpm test` from the root runs them with the rest. They use a real Postgres: by default a throwaway server from the `embedded-postgres`
binaries, started once per run on a free local port. To use a server you run instead, set `API_TEST_DATABASE_URL` to a URL whose user may
create databases; each test makes its own database and drops it. The vector runners and the process's own test load the crypto core's
module, so run `pnpm build:wasm` once before them (after `pnpm gates:rust`, the crate gates, whose pass every build needs), and again
when `crypto/` changes; in CI the test parts take the module the rust job built. Each vector runner checks that its claim in `packages/vectors/coverage.json` is exactly the cases it runs.
The test backends run the open edition, as the default command does. The commercial edition's own tests start theirs on that edition, and
`API_TEST_EDITION=commercial` runs the rest on it too; without its folder, that setting fails every test backend, naming the variable, rather than
run another edition.
