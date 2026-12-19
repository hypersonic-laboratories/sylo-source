# Edge Worker

The edge Worker routes each person's connection to their Sylo: the `Sylo` Durable Object, one per person, named by their account id and Sylo
slot (by a dev user's id where dev tokens are taken) and created in its deployment's Cloudflare jurisdiction (production: US; staging: EU). The model module lives in `src/model/`, and so
does everything else that knows the model's provider: `sylo web search` (`src/model/web-search.ts`) is a call to the model's own endpoint with
OpenRouter's web search tool. `src/cli/` wires the command line into your Sylo and knows no provider.

## Run it locally

Build the crypto core's module first (`pnpm gates:rust`, then `pnpm build:wasm`, at the root: [`README.md`](../../README.md#set-up)): the Worker
bundles `crypto/wasm/dist/wasm/sylo_crypto.wasm`, and `pnpm dev` stops and says so when it isn't there. Then `pnpm dev` from the root runs
`wrangler dev` on `wrangler.jsonc`'s top level, `SYLO_ENV` `local`, at `http://127.0.0.1:8787`; it needs no Cloudflare account. Its secrets come
from `apps/edge/.dev.vars`, one `NAME=value` per line, which git ignores; restart `pnpm dev` after changing it.

- `DEV_TOKENS`: the dev tokens it takes (below), each reaching a dev user's plaintext Sylo. `pnpm --filter @sylo/chat dev-users --env local
  --dev-vars <user id>` adds the user to the token file and writes the file here as this line, on one line.
- `OPENROUTER_API_KEY`: the model key. Without it no turn starts and messages wait in the queue. Locally, a key of its own with a small credit
  limit, never staging's ([`docs/ops/secrets.md`](../../docs/ops/secrets.md)).
- With a local backend ([`apps/api/README.md`](../api/README.md#run-it-locally)): its `SESSION_TOKEN_KEYS`, `BACKEND_URL`
  (`http://127.0.0.1:8080`) and `EDGE_SERVICE_KEY`, the private half of the service key whose public half is in the backend's `SERVICE_KEYS`.
  A session token from a dev sign-in there then reaches an account's sealed Sylo, which takes its chain from that backend and sends its
  records there.
- `GROQ_API_KEY`, optionally, a Worker secret: with it a voice message goes straight to Groq's `whisper-large-v3-turbo` (a multipart upload, the person's
  custom words as the prompt), which is faster and kept every word where OpenRouter's Whisper route did not. A take sent this way has none of OpenRouter's
  zero-retention routing, so the key's account must have Groq's zero data retention turned on (otherwise Groq may keep the audio for up to 30 days). Without the key, a take goes through OpenRouter as below. With both keys, a take Groq could not hear (its key refused, its limit reached, an outage or no answer in 15 s) is sent on to OpenRouter, so it reaches OpenRouter's route too; a take Groq called unreadable or too large is not.
- `TRANSCRIPTION_MODEL_ID`, optionally: the speech-to-text model for voice messages through OpenRouter (default `mistralai/voxtral-small-transcribe-3-0`), called through `MODEL_BASE_URL` with
  `OPENROUTER_API_KEY` and only on providers with zero data retention. Without either key a voice message answers `unavailable`.
- `IMAGE_MODEL_ID`, optionally: pins one model for `sylo image make`, for words and for pictures given. Absent, words alone go to `microsoft/mai-image-2.6` (about $0.039 a 1K picture) and pictures
  given to `google/gemini-3-pro-image` (about $0.137), both through OpenRouter, called through `MODEL_BASE_URL` with `OPENROUTER_API_KEY` and only on providers with zero data retention: a pinned slug must have such
  an endpoint, or every picture is refused. `@cf/black-forest-labs/flux-2-klein-9b` pins the open-weight model on Cloudflare Workers AI instead (the `AI` binding, no key, no AI Gateway; booked at $0.017 and $0.002 for each
  picture given; it is the only model drawn with there). With no key, a picture answers `unavailable`.
- Clips (`sylo video make`) use the same `MODEL_BASE_URL` and `OPENROUTER_API_KEY` and need nothing more; with no key a clip answers `unavailable`. **They are not zero retention** (OpenRouter's video API is not eligible for it): see `docs/ops/videos.md`. A clip is $0.40 and is booked under the Sparks category `video`.
- `SPARKS_FREE_WEEKLY`, optionally: the Sparks a person on the Free plan has each week (a whole number), in place of the built-in amount
  (`apps/edge/src/sparks.ts`). Every paid call (model, search, feed pictures, browser minutes) is booked in dollars to the person's account
  and counted against it in Sparks; past the week's Sparks their Sylo rests until the week refills and says so. A small value is how a
  local run shows the stop.
- `SPEND_TEST_ACCOUNTS`, optionally: test accounts whose spend ceiling is raised, comma-separated account ids (at most 16; a Worker secret on a deployed edge, not a var).
  Each gets a day of `SPEND_TEST_DAY_USD` (a var, a number up to 1000, default 200; a calls ceiling no lower than Max's) and a week of seven such days in Sparks, whatever its plan.
  Staging and locally only: production, a home and an unknown deployment ignore the list in code and log `spend.test_accounts_ignored` once. Metering, the categories and
  every per-feature cap are unchanged, and an account not listed keeps its plan's ceiling. The edge knows accounts by id, so an email is not an entry.
- `ADMIN_ACCOUNTS`, optionally and for now: accounts on the Max plan whatever the backend says, comma-separated account ids (at most 16, a Worker
  secret on a deployed edge, not a var, so a deploy keeps it). A person's plan lives in the backend (see [Plans](../api/README.md#plans)): set it
  there, not here; this list stays only until the accounts on it have moved. Each gets 10B Sparks a week and a $20 day (`MAX_PLAN_DAY`).
  Unset, nobody. The team's own and the test accounts only; production's is the code owner's to set. A put replaces the whole list and nobody can read it
  back, so put every account at once; ids may be apart by commas, semicolons, spaces or new lines, quoted or with `.main`. On a deployed edge an
  id is an account's whole id (43 characters); locally a dev user's id is one too. An entry that still names no account, or a 17th different
  one, fails the health check (`admin_accounts_invalid`) instead of putting the accounts it meant on Free in silence. A put takes effect at
  once with no deploy, so check it straight after: `curl -s https://edge.staging.sylo.im/health` must answer `ok`.
- `SEARCH_ENGINE`, optionally: `sylo web search`'s engine, `exa` (the default), `parallel` or `perplexity`.
- With a local key-release Worker ([`apps/keyrelease/README.md`](../keyrelease/README.md)): `KEYRELEASE_KEY_SET`, the local key set its
  `keyrelease-secret master --env local` printed, which routines' releases are checked with (below). Staging's and production's are built in.
- With a browser box in Docker ([`apps/browser/README.md`](../browser/README.md#your-sylo-and-a-local-box)): `BOX_DEV_URL`, `BOX_DEV_START`
  and `BOX_DEV_SECRET`, and `BOX_DEV_NEKO_URL` when neko's page isn't at the runner's default (below).

`pnpm chat` talks to it with a dev token, and `pnpm chat --api http://127.0.0.1:8080` signs in at a local backend first
([`tools/chat/README.md`](../../tools/chat/README.md)). The tests (`pnpm test` at the root) run in workerd and need the module, but no
`.dev.vars`.

## Routes

- `GET /health`: `ok`, or 503 with a code when the deployment can't serve: `unknown_environment` (`SYLO_ENV` missing or unknown),
  `dev_tokens_in_production`, `trace_key_of_staging` (production given staging's trace key, as a var or a secret: it keeps no trace with it),
  `session_keys_invalid` (staging and production without the backend's session keys, or keys anywhere that
  don't parse), `backend_unconfigured` (staging and production without the backend's https address in `BACKEND_URL` or a readable
  `EDGE_SERVICE_KEY`), `key_set_invalid` (a local `KEYRELEASE_KEY_SET` that breaks the key release spec's rule 4), `key_set_missing` (staging or
  production with the key-release Worker bound and no key set for it in the build), `standalone_environment_invalid` (a standalone server whose
  `STANDALONE_ENVIRONMENT` names no environment it signs under), `server_key_invalid`, `server_key_mismatch` and `server_proof_unconfigured` (a
  standalone server whose identity key is unreadable, isn't the one `SERVER_KEY_ID` names, or whose proofs' members are out of form),
  `server_start_invalid` (a standalone server whose `SERVER_STARTED` is not a whole number of milliseconds), or `eu_jurisdiction_unavailable`. A passing check may also name warnings in a
  `sylo-warnings` header, content-free codes apart by commas, its answer still `ok`: today only a standalone server's `spend_day_unreadable`
  ([`docs/architecture/standalone.md`](../../docs/architecture/standalone.md)).
- `GET /connect`: the WebSocket to your Sylo. Its frames are the client protocol's:
  [`docs/specs/client-protocol/v1.md`](../../docs/specs/client-protocol/v1.md).
- `POST /dev/reset`: clears the caller's own Sylo, on local and staging (below). Production has no such route.
- `POST /dev/onboarding-reset`: starts the caller's guided start in the conversation over, on local and staging, keeping everything else (below). Production has no such route.
- `POST /dev/app-files`: gives the caller's own Sylo a Hub app with files in its folder, on local and staging, with the same bearer token and refusals as
  `/dev/reset`. Send `{"app": "meeting-notes", "files": [{"name": "Notes.md", "bytes": 3000}], "install": true}` (at most 20 files and 2 MiB in all, names of 1 to 64
  letters, digits, `.`, `-`, `_` or spaces): it adds the app the way the Hub's Add does when `install` is true and writes deterministic filler of that size
  through the apps' files path, answering what landed. It needs a signed-in device that holds the account's keys (else 503); 409 for an app not added without
  `install`, 422 for an app the Hub does not list. Production has no such route.
- `POST /dev/app-faults`: makes a Hub app's next storage calls (`sylo.kv`, `sylo.files`) fail on demand, on local and staging, with the same bearer token and refusals as `/dev/reset`.
  Send `{"app": "meeting-notes", "code": "drive_full", "count": 3}` (`code` is `drive_full`, `too_large`, `not_found`, `rate_limited` or `unavailable`, `count` 1 to 50; `drive_full` takes
  `where` of `drive` or `app`, `too_large` a `limit` in bytes, `rate_limited` a `retryAfter`, `unavailable` a `why`) to queue the refusal, or `{"app": "meeting-notes", "clear": true}`: the
  app's next calls are answered with it before the store is touched, and the answer says how many are left. Production has no such route, and its object builds no queue.
- `POST /dev/error-check`: the live check of error reporting, on local and staging (see Errors below). Production has no such route.
- `GET /dev/box`, `POST /dev/box/start`, `POST /dev/box/stop`: the caller's own browser box, on local and staging (see The browser box
  below). Production has no such route.
- `GET /oauth/callback`: where a provider sends the browser back after the person's consent (below). It takes no credentials.
- `POST /v1/purge/{account}`: the backend's alone, once it has purged a deleted account (backend API spec, rule 122). It takes a purge token,
  a session token whose `aud` is `purge`, issued for a minute, naming that account, which the edge checks with `SESSION_TOKEN_KEYS` as it
  checks an edge token; then it deletes that account's Sylo's storage, alarm and connections, restarts it, and has the key-release Worker's
  per-person object of the account delete its own. `{}` once both have, `unavailable` while either is out of reach, `unauthenticated` for
  any other token.
- `GET /v1/place`: a joining device's or browser's place token (backend API spec, rule 141), `{"place"}`: the country, region and city
  Cloudflare's lookup of the requester's address gives (`request.cf`; `XX` for a country it can't name), signed by the core with
  `EDGE_SERVICE_KEY` in an instance made for that one token. No credentials (a credential or a query is `invalid_request`), any origin may
  read it, 30 a minute from one source (`rate_limited` with `Retry-After: 60`), counted by Cloudflare's rate limiting binding `PLACE_LIMIT`
  keyed by the address's SHA-256 alone (staging and production bind it; local development, without it, sets no limit; a standalone server,
  which has no binding, counts each source itself, the same 30 a minute, in the edge's memory: `Services.sourceLimits`). It
  logs only its status (`place.answered`), and answers `unavailable` without the service key.
- `POST /.well-known/sylo-server`: a standalone server's proof of its identity (crypto objects spec, rule 370), and only there: on every other
  deployment the path is answered as any unknown one. The body is `{"nonce": "<base64url of 32 bytes>"}` and nothing else, at most 256 bytes;
  the answer `{"proof": "<base64url>"}`, a server proof the core makes with the server's key (`SERVER_KEY`) in an instance made for this one
  request, naming the server's origin (`SERVER_ORIGIN`), the edge's connection and the backend on it, its release (`SYLO_RELEASE`), the backend
  API's version and how a sign-in code arrives (`SIGN_IN_CODE`). No credentials, any origin may read it (a browser's preflight is answered), and
  nothing of a request is kept but its source's count; it logs only its status (`server_proof.answered`). Its refusals: `too_large` (413),
  `malformed` and `invalid_request` (400), `not_found` (404) for another method, `unavailable` (503), and `rate_limited` (429) for a source past
  its 120 asks a minute (`PROOF_REQUESTS`), counted in the edge's memory (`Services.sourceLimits`) and refused before the core is asked, with
  `Retry-After` saying the whole seconds until the minute ends. The minutes are fixed on the clock, so a source can make up to 240 in a few seconds
  across a minute's edge ([`docs/architecture/standalone.md`](../../docs/architecture/standalone.md)).

## Connecting

A client offers two subprotocols in `Sec-WebSocket-Protocol`: `sylo`, and `sylo.bearer.<token>`. The server answers with `sylo` alone. The token
travels there because it's the one header a browser's WebSocket can set, and a token in the URL would reach request logs.

```ts
new WebSocket("wss://<host>/connect", ["sylo", `sylo.bearer.${token}`]);
```

| Status | When |
|---|---|
| 101 | Connected; the response's `Sec-WebSocket-Protocol` is `sylo`, or `sylo.host` for a device host |
| 400 | `sylo` wasn't offered |
| 401 | No token, more than one, or one the edge doesn't take (below) |
| 403 | A session token whose user has no account yet: there's no Sylo to reach until a device enrolls; or `sylo.host` offered where hosts aren't taken, or with a browser's companion session |
| 405, 426 | Not a GET, or not a WebSocket upgrade |

A **device host**, such as the Sylo app on a Mac, offers `sylo.host` as well (the client protocol, section "Device hosts"). Local, staging
and production take hosts (`offersHands`, `src/env.ts`); an unknown deployment answers 403 before it reads a token, and your Sylo's object
refuses a host there too. Local and staging link a host on trust; production links one only with a host proof, that it runs on a device the
bundle lists, and has it carry out a send or a delete only on that device's signed approval (`requiresHostProof`; the client protocol, rules
972 to 977). A host's connection carries calls and results only: `src/hosts.ts` takes its
frames, in an order of their own, and the portable core in `packages/loop/src/hosts.ts` links hosts, routes each turn's or task's calls, one at a
time per host, and checks their grants. Logs about hosts (`host.link`, `host.call`) hold ops, codes, grants, sizes and durations.
`pnpm chat -- --echo-host` connects a host that runs nothing, to try it.

A **browser** connects with the edge token of its companion session, which names the grant a full device signed for it (backend API spec,
rule 134). Only `/connect` takes such a token (`checkSessionToken` with `companions: true`); the edge passes the grant's id to your Sylo with
the connection (`sylo-role: companion`, `sylo-grant`), and your Sylo takes it as a companion's (the client protocol, rules 250 to 260; below).

## Session tokens

The backend signs a pair of session tokens when someone signs in, and renews them from their session every 15 minutes
([`apps/api/README.md`](../api/README.md)). The edge takes only the **edge token** (`aud` `edge`); the backend token, which the device sends
only to the backend, is refused here, and the edge token is refused there. The edge checks it with no round trip (`src/session.ts`): Ed25519
under one of the backend's public keys, picked by the name the token gives, from the Worker secret `SESSION_TOKEN_KEYS` (a JSON object from 1
or 2 key names to base64url of each 32-byte public key; two while one key replaces the other; a key that isn't canonical or is of small order
makes the whole secret invalid, since workerd's WebCrypto would take a forged signature under one); for this `SYLO_ENV`; not expired. A token
that passes reaches the Durable Object named by the token's account id and slot, `<account>.main` (the account id in base64url, then the slot),
and opens nothing there by itself: a device still proves the connection. Staging and production take only session tokens, and their health
check fails without valid keys. A session token holds dots and a dev token none, so the two never pass for each other.

A standalone server's edge also takes no session or purge token issued before the server's latest start (`tokensIssuedFrom`, `src/env.ts`): the
time in `SERVER_STARTED`, which the image's start reads before its backend runs. The server's list of who may sign in changes only at a start, and
its backend ends the sessions of everyone off it before it serves (backend API spec, rule 228), so a token from before is refused as an invalid
one, and a listed person's phone gets a new one from its session and connects again. Every other deployment takes a token of any age within its
time.

## Calling the backend

`src/backend.ts` sends the backend's requests with the service signature (backend API spec, rules 11 to 16): a new time and nonce for every
attempt, and a signature from `src/service-key.ts`. That signer reads the Worker secret `EDGE_SERVICE_KEY` (`<name>:<base64url of the 32-byte
Ed25519 private key>`) into a crypto core instance of its own, which holds that key and nothing else, and wipes its own copy of the seed; the
secret's text itself stays in the Worker's `env` for the isolate's life, as every Worker secret does. So wherever the signer is kept, in a
Durable Object's field or the module's scope, it shares no instance with a person's keys, and a Durable Object dropping everything in its own
instance leaves it working. The signer's instance is made for the edge's own environment, and it signs over the body's SHA-256, which the
client takes with WebCrypto, so a body of any size is one small call. The key is made by the crypto core, through
`pnpm --filter @sylo/api service-key <name>` ([`docs/ops/secrets.md`](../../docs/ops/secrets.md)).

An account's Sylo calls the backend at the Worker secret `BACKEND_URL`, the backend's https origin, which stays out of the repository
(`src/sylo-backend.ts`): its key bundle (`get_bundle`), each intent a device signed for it before it uses one (`post_intent`), its outbox's
changesets, and, when its storage starts empty, the history the backend kept. A request under an intent also carries the activation's key and
an activation request it signs for that request's own time and nonce (backend API spec, rules 82 and 83). Without `BACKEND_URL` (the tests set
it, and a local backend's `.dev.vars` can) a sealed Sylo has no chain to seal to.

### When the backend is down

The conversation carries on from the object's own storage: the chain is pinned there, edge tokens are checked with no round trip, and turns
and runs never call the backend, so messages are stored, acknowledged and answered as ever. Every request gives up after 20 seconds, as a
network failure does, so a backend that hangs never holds frames up for longer; writes are idempotent (rule 16), so giving up is safe. What
the outbox couldn't send waits in storage, and while keys are held the awake timer tries again, backing off from 15 seconds to 2 minutes
(within the idle tail); once keys drop, the next session's unlock tries first. While anything waits for that reason the history lags: every
connection gets `history` `lagging`, each sync carries it, and `history` `current` follows once the backend has taken everything (client
protocol, rules 66 to 68). The time the lag began is kept in the key-value storage, content-free, so a restart still tells it.

## Environments and dev tokens

`SYLO_ENV` names the deployment: `local` (dev and the tests), `staging` or `production`. Each wrangler environment sets it.

Dev tokens are taken only on `local`, where there may be no backend to sign in at; staging signs in at its backend, and production refuses
dev tokens and fails its health check while the secret is bound. They come from the Worker secret `DEV_TOKENS`: a JSON object from
token to user id, such as `{"<token>": "dev-alice"}`. A token is 32 to 256 base64url characters; a user id is 1 to 64 characters from `A`-`Z`,
`a`-`z`, `0`-`9`, `-` and `_`; several tokens may name one user. Anything else in the secret refuses every token. A dev token reaches the
Durable Object named by its user id.

Locally, put `DEV_TOKENS={"<token>":"<user id>"}` in `apps/edge/.dev.vars` and run `pnpm dev`; with a local backend, add what
[Run it locally](#run-it-locally) lists. workerd has no jurisdictions, so local objects are created without one. `syloJurisdiction` (`src/env.ts`) is the one place that
chooses: `us` for production, `eu` for staging and for an unknown `SYLO_ENV`, none locally and at a home. The health check's code
`eu_jurisdiction_unavailable` keeps its name and means the deployment's own jurisdiction, whichever it is.

### Starting a dev user over

`POST /dev/reset` with `Authorization: Bearer <token>`, an edge token from a dev sign-in's session (an email session's is refused, 403) or,
where they're taken, a dev token, clears the Sylo that token
reaches, and no one else's: its transcript,
queue, notes, checkpoints, presence and alarm are deleted, its connections close with 1001, and the object restarts empty, ending a turn in
progress, its keys dropped. A device that reconnects holds a transcript the server no longer has, so it gets the empty thread (client
protocol rule 41). What an account's Sylo sent the backend stays there, and the reset marks a fresh start, so the object begins a history of its
own rather than reading that one back.
It is not a loss of storage (crypto objects spec, rules 79 and 100): when the storage began, the approvals' uses and the cancel records stay
(`src/dev-reset-keep.ts`), so an approval signed at once after a reset is taken, and one used before it is still refused. Cards and the rest go.
`pnpm chat --reset` does this for the `--user` and `--env` it's given.

| Status | When |
|---|---|
| 204 | Cleared |
| 401 | No bearer token, or one the edge doesn't take |
| 403 | A session token whose user has no account yet |
| 404 | Production, or an unknown `SYLO_ENV` |
| 405 | Not a POST |

### Seeing the guided start again

`POST /dev/onboarding-reset`, with the same bearer token and the same refusals as `/dev/reset` (204, 401, 403, 404 in production or an unknown
`SYLO_ENV`, 405), starts the guided start in the conversation over (client protocol, rules 284 to 296) for the caller's own Sylo, and keeps
everything else. It forgets where the greeting stands, starts the guided start's marker over under new message ids, and says the opening
(beats 1 to 3) again in the conversation as it stands, the card in the third, as soon as the Sylo holds keys. It **clears** the greeting marker
and the guided start's marker, and nothing more: the conversation, notes, pages, connected accounts, profile, stickers and keys are untouched, so
an account that is already connected stays connected (the email card shows it so on a device) and the step waits to be asked or skipped.
Production answers 404 for the route and the object itself refuses the call, so the refusal does not rest on the route alone.

## Your Sylo

Each connection speaks the client protocol: its newest minor (`PROTOCOL_MINOR` in the protocol's frames), or the older minor its client speaks; from minor 10 its `welcome` also says the newest. Your Sylo stores each of the person's messages and
acknowledges it at once (a repeated `clientMessageId` is acknowledged again and never stored twice), sends every committed message to every open
connection, and answers `hello` with `welcome` and the sync: the messages after the client's `afterSeq` (the latest 200 at most), then the
person's reactions on the latest 200 messages (and, to a client of minor 5, your Sylo's own), then, to a client of minor 2, the 500 side
threads changed most recently, then presence, then your Sylo's profile, then, to a client of minor 1 or more, its hosts (and again whenever
they change). A `pause_host` or `forget_host` naming a host that isn't linked is dropped.

The person names your Sylo and picks its character on a device, which sends `profile` (client protocol, rules 50 to 52): your Sylo keeps it in
the store (sealed in `core` for an account's), tells every connection, and goes by that name from its next turn (the prompt's settings line).
From minor 18 the same `profile` may say what the person would like to be called (`personName`, rules 234 to 237): kept with it, told only to
connections of minor 18, left as it was by a profile that says nothing of it (an older device's), taken away with `null`, and the name your
Sylo calls them by in its turns, tasks and routine runs ("Call them …" on the same line).
The person's reaction on a message (`reaction`, client protocol, rules 69 to 73) is kept the same way, the latest on each message (sealed in
`conversation` for an account's), and told to every connection; one that names no message is dropped. Your Sylo's own reaction on one of the
person's messages (rules 121 to 124) is kept beside it, never in its place, and told to connections of minor 5 alone, so an older client gets
exactly the frames it got before. Only code inside the object sets one (`reactAsSylo`, a field no stub can call): a client's `reaction` is
always the person's. A turn sets one with `sylo chat react`, once, on the person's latest message in the thread it answers in (rule 129).
Every turn reads the reactions set on the messages in its view, and a background task the person's on each message of theirs it takes (rule
125). The person's reaction on one of your Sylo's recent messages may start a reaction turn (rules 126 to 128): a few seconds after the
latest one, never while another turn runs, at most 8 in an hour and 40 in a day. It runs `sylo chat` and nothing else, shows nothing until
its first word, and may end having said nothing; a reply that says nothing, such as "." or "(no reply)", is no message either. When the
reaction says yes to something your Sylo offered, it asks for one ordinary turn to do the work (`sylo chat act`), counted against the same
limits, and only for a reaction on your Sylo's own latest message of the thread that still stands. The reactions waiting for a turn, and
when those turns began, are kept in the object's storage as seqs and times alone (`reactionsWaiting`, `reactionTurnStarts`), never an
emoji, so a restart or hibernation forgets neither a reaction nor a limit. A reaction approves nothing (rule 130).
Once for each person, your Sylo writes the conversation's first message itself: the greeting (client protocol, rules 213 to 221, `src/greeting.ts`).
A device asks with `greet` when the person has just set their Sylo up and opens the conversation, and is answered on its connection alone
(`started`, or `not_new`, `greeted`, `under_way`, `unavailable`). Who is new is read then, from the conversation and the marker alone: a
conversation that has never held a message, in a history that is all the person has (a sealed Sylo with a backend has read a lost storage back,
or found nothing; until then the answer is `unavailable`, asked again later), whatever notes, pages or accounts were kept first and whenever
the profile was. Where it stands is a marker in the object's own storage (`greeting`: a state and how many greeting turns wrote nothing; none
yet reads as offered), never a word, so two devices asking at once, a reconnect or a reinstall start one greeting. A conversation that holds any
message is `not_new`, and settles the marker: an existing tester is never greeted. Without keys the latest `greet` waits for a session and is
answered after the syncs. The greeting turn (`Turns`, kind `greeting`) starts once nothing else waits, reads a fixed instruction with the facts
true then (the accounts connected, the notes kept and how many an import brought in, as counts read when it starts and kept nowhere) and an
empty view, runs no command (its command line is held to no namespace, which refuses every line, a help page's included), and is cut short after 2
calls, the second without commands. It shows `thinking` from its start. A
message of the person's that arrives before its first word ends it unsent, one that came while it was still starting included; one after waits for the next turn, as for a reaction turn. One that
fails or writes nothing writes no notice and leaves one more try to the next `greet`; after two, none. The log holds `greeting.asked` (outcome,
code) and `greeting.ended` (how, the count), never the facts or the words.
A side thread's title, pin and archive (`thread_set`, client protocol, rules 89 to 93) are kept the same way, each change over what was kept,
and told to every connection of minor 2 as a `thread` holding all three; one for a thread erased and not written in since is dropped.

Connections hibernate between frames, so nothing that must last lives only in memory: a connection keeps its role, phase and minor in its
attachment (a host's also which host it is and what it said of itself, its name too, which never reaches storage), and the transcript, the queue of messages waiting for a turn, and presence's state and start time live in the object's storage. The runtime
answers the exact keepalive ping without waking the object. A client's close is answered with its own code, or with 1000 when that code can't be
sent (1005, 1006).

## Turns

A stored message goes to the turns (`Turns` in `@sylo/loop/turns`), which never hold up the acknowledgement. One turn runs at a time: a pi
`Agent` built for that turn, with the model from `src/model/` and the `sylo` tool on the deployment's command line (`src/cli/`). Its replies
stream to every connection as `delta` frames and are committed as your Sylo's messages; presence is `thinking` while it runs, and goes back to
`idle` only after its last message is committed.

Turns run in the object's alarm, never in a frame's handler: admitting a message only steers the turn already running or sets the alarm for
when its batch closes, and the alarm starts the turn and drives it.

- **Batching.** Messages that arrive close together are one batch: it closes 400 ms after the latest, held while `typing` frames keep coming
  (up to 3 s after the latest message) and never more than 4 s after the first. A closed batch starts a turn.
- **Steering or waiting.** A batch that closes while the turn is still working (thinking or running commands) steers it: the model reads it at
  its next step. Once the turn is writing its answer (a model reply that runs no commands), what comes in waits and starts the next turn as soon
  as this one ends, with its own steps and budget. A message for a background run never reaches the turns (below).
- **Stop.** `stop` without a `runId` stops the turn, which ends with what it had written; messages it hadn't read start the next turn. A message
  that only asks to stop ("stop", "never mind", "hold on") stops it the same way the moment it arrives, then gets a short answer of its own.
- **Several messages.** Each model reply is a message of its own, and so is each paragraph: a blank line starts the next message, except inside
  a code block.
- **A promise without a command.** A reply that says your Sylo is about to do something ("starting that now", "let me check") but runs
  no command gets one more call, with a note, instead of the turn ending on it; once per turn or run. A background run holds such a reply
  back until it shows whether it was the answer.
- **When a turn can't answer.** A turn that fails (a model error or timeout, after the model module's own retries) or that runs out of steps or
  budget without answering ends with one short message in your Sylo's voice. A failed turn isn't retried: the person's next message starts the
  next turn, and messages it never read start one at once.

A turn has at most 4 steps that may run commands, besides up to 4 that only read a manual, then one call without them, whose note ends
its request; past its cost ceiling it stops. Without `OPENROUTER_API_KEY`
(as in the tests) no turn starts and messages wait in the queue. A connection that opens mid-reply gets the text so far in its sync.

## Background runs

Anything slow goes to a background run (`Runs` in `@sylo/loop/runs`), which the model starts from a turn with `sylo task start`. The command
returns at once with the run's id; the run works on its own, never inside that call. Up to 4 runs go at once, each its own pi `Agent` with its
own checkpoint, steps (16, besides up to 4 that only read a manual, then a wrap-up call) and cost ceiling.

- **What the person sees.** `run_start` when a run starts, `run_update` when it waits on them or goes on, `run_end` (`done`, `failed` or
  `stopped`) when it ends; the sync lists the runs that haven't ended and, to a client of minor 8 or more, the `run_end` of the 64 that
  ended most recently (from the runs table's plaintext id, status and end time), so a device back after one ended learns how. Presence is
  `working` while a run works (its title the label) and
  `needs-you` while one waits; a turn outranks both, as `thinking`. What a run writes beside its commands stays with it: only its answer, a
  reply that ran no commands, reaches the person, as your Sylo's messages carrying the run's id. A run that fails or runs out of room without
  answering says so in one line naming it.
- **Steering.** A `steer` frame naming a run that hasn't ended goes to that run's mail, not to the turns: the run reads it at its next step. A
  turn passes on what the person says about a run with `sylo task steer`, and a turn's prompt lists the runs going, by id. A `steer` naming a
  run that has ended is routed like a `send`.
- **Asking and waiting.** A run asks the person with `sylo task ask`: the question is committed as its message, and the run pauses once that
  step ends, holding no slice and no alarm. Their answer resumes it: a `steer` naming it, a `send` that reads as an answer while it's the one
  run waiting and its question is the last thing your Sylo said (20 words at most, not a question of its own, not a stop), or what a turn
  passes on.
- **Stopping.** `stop` with a `runId`, or `sylo task cancel`, ends the run `stopped` with what it had sent. Messages it never took go back to
  the turns.
- **Alarms.** The same alarm drives the turns and the runs. Work that comes due while an alarm runs, such as a turn for a new message or a run
  just started, starts inside it, so a run's slice never makes the conversation wait for the next alarm. A run starts steps for about 3
  minutes of each slice, then yields to the next alarm, so alarms busy with runs end often.

## Restarts and deploys

A deploy, an eviction or a crash discards the object's memory mid-turn. Each chat's turn carries on from its own checkpoint (in the store, under
`front-turn` for the main chat and `front-turn:<thread>` for a side chat, listed by `chat-turns`), which it saves after the person's messages reach the model, after each model reply, before and after each command, and after
each message it commits.

- **Connections.** A deploy drops every connection within seconds, without a close frame: clients see 1006, not the 1001 the client protocol
  names for a restart. They reconnect as after any close, and the sync brings them up to date, presence `thinking` included while a turn waits
  to be carried on.
- **What a restart can lose.** The runtime commits the writes the object makes between two waits on I/O together, and holds the frames and
  requests it sends after them until they're durable. A restart before then loses those writes, but nothing sent after them has left the
  object: the turn or run carries on from its last durable save as though the lost part never ran, and the writes of any command in that part
  are gone with it.
- **Starting up.** The constructor looks for a turn's checkpoint and for messages waiting in the queue, and sets an alarm for them. The next
  alarm carries the turn on: a reply whose commands were cut off is served from the checkpoint rather than asked of the model again, and a reply
  cut off mid-stream is asked for again with what the person already has of it, so it carries on instead of repeating itself.
- **Commands run at most once.** Each command has an idempotency key (the turn, the step and its place in the reply), and the checkpoint keeps
  its outcome under that key. A resumed turn reuses a recorded outcome, and a command cut off before its outcome was saved isn't run again: the
  model is told it may have run. A handler gets the key as `call.key`, to pass on to whatever it reaches outside.
- **Slices.** An alarm drives turns for at most 13 minutes, inside Cloudflare's 15-minute limit for an alarm. No step starts with less than 5
  minutes left; at 13 minutes whatever is in flight is cut off, and the next alarm carries the turn on.
- **Ending.** A turn's end, and the one line it says when it can't answer, are written before the line is committed, so a restart in between
  still says it, once.
- **Runs** resume the same way, each from its own checkpoint (under `run:<id>`), with the same at-most-once commands. A run waiting on the
  person waits across restarts, and the mail it hadn't taken waits with it.
- **Retries.** A failed alarm is retried by the runtime; each retry carries on from the checkpoint like any alarm. A turn resumed 3 times without
  completing a step, or found by an alarm retried 3 times, is given up with the line a failed turn says.
- **Rolling back past the skill runtime.** A task or turn that follows a Hub skill (the commands spec, rule 184) is held to the skill's commands and
  sites by this edge, and the skill's id and body hash are kept with it so a restart finds it again. An edge rolled back to code from before the skill
  runtime (#1250) does not know the mark: a task or a turn that was resumed there carries on with no restriction at all, as though it had read no
  skill, though the person saw it start under one. So before such a rollback, wait for the tasks that follow a skill to end (or cancel them), and
  prefer to roll forward with a fix.

Turns and runs log content-free events to Workers Logs (`model.call`, `turn.end`, `turn.retried`, `turn.resumed`, `run.end`, `run.resumed`, `alarm.retry`,
`alarm.failed`: counts, codes, durations and token counts, never text). Each command the model calls is `command.ran`: its catalogue name
when it named one, how it ended (`ran`, `help`, `refused` by the command line before any action ran, `error` from its action, or `card` with
the card's kind), the code, and how long it took. `turn.end` and `run.end` say how many commands ran an action (`commands_ran`) and why the
model stopped (`stop_reason`), so a reply that says "done" can be read against what was done.

## The browser box

Your Sylo's browser is a container its own Durable Object owns, the box ([`apps/browser`](../browser/README.md),
[`docs/specs/browser-box/v1.md`](../../docs/specs/browser-box/v1.md)). Staging's and production's configs give the `Sylo` class a container
under Cloudflare's `durable_object` scheduling policy, with one image, `box`, built from `apps/browser/image/Dockerfile` by the deploy, with the
repository's root as its build context; the top level has none. `src/box/` runs its life behind `BoxPlatform`, so the same code drives the
runtime's container and, locally, a box in Docker.

- **A start** makes a start id (16 random bytes) and a secret (32), keeps both with the box's record in the object's storage, and starts the
  image the platform holds for `box` now, on `standard-3` (2 vCPU, 8 GiB) with the internet on. The container's environment holds the two as
  `SYLO_BOX_START` and `SYLO_BOX_SECRET`, new random logins for neko, the time zone a device last gave (`UTC` without one) and Chrome's
  sandbox on. No relay: the box gets one when its first view opens (below).
- **The health wait** asks the broker's port 8790 for `/sylo` with the start's secret every half second: any answer but 401 means the broker
  is up and holds this start. An image with no broker yet counts as up once neko's page (`/health` on port 8080) has answered for 10 seconds.
  A box that answers 401, exits, or is silent for 90 seconds has failed, and is stopped. A task's box that exits or is silent is then
  started once more, with a new start and secret, before the task hears of it; a read's box, the developer route's and a box in Docker get
  one start.
- **What holds it up.** A browser task starting holds the box, with `monitor()` while it works; it parks 10 minutes after the task ends and
  15 while the task waits on the person, but never while a viewer is connected: then 15 minutes after the last one leaves. Parking runs the hooks that save what must outlive the box, then destroys the container. The answer
  to a waiting task starts a new box once its old one parked. A running box keeps its image; a task's start moves one nothing held to the
  newest image first.
- **Restarts and deploys.** While a box runs, the object's alarm comes every 4 minutes at least: a deploy shuts a live object down about 5
  minutes after it, and nothing else wakes it. Each new instance sets the container's inactivity timeout (10 minutes, the backstop) again, and
  `monitor()` while a task runs. A box found stopped is metered to when it was last seen and forgotten. An object that existed before its
  class gained the container sees none for a few minutes: its box is "not available yet" (`not_yet`). A task's start, a waiting task's answer and a
  read ask the broker of a box they find up once with the record's secret: a 401 is a box that restarted under the record, so it is destroyed, forgotten
  (`box.lost`, reason `restarted`) and a new one started with a secret of its own; a box in Docker keeps the runner's secret, so there that start fails as
  `wrong_start`, which `sylo task start --open` tells the model as a browser that "had restarted and did not open".
- **Where it runs.** Where the box's address shows up on the internet is where its container runs, and that is the Durable Object's place, which for
  every Sylo is its deployment's jurisdiction (`syloNamespace`: the EU on staging, the US in production). `ctx.container.start()` takes no location,
  region or jurisdiction option; the `constraints` (regions, jurisdiction) of
  [Placement](https://developers.cloudflare.com/containers/platform-details/placement/) are a container application's, fixed in config for every instance
  of the class, and `apps/bench` takes them on the `default` scheduling policy, which the `Sylo` class doesn't use and can't switch to (the policy is
  immutable). Under the `durable_object` policy Cloudflare's Placement page says the container's eligible locations come from its Durable Object's
  jurisdiction, that the two are not promised the same location inside it, and that a jurisdiction limits where containers run but not where
  images and snapshots are stored. Staging's boxes have been seen in the EU; a box under the `us` jurisdiction has not been tried, and is checked
  before production's first deploy. On staging a person in the United States therefore gets an EU box: staging's showed Cloudflare address 104.28.163.86, which Cloudflare's own
  [geofeed](https://api.cloudflare.com/local-ip-ranges.csv) places in Dreieich, DE-HE, so sites serve their German version. The time zone
  is the person's (`TZ`, from the device's zone); the language is Chrome's own until a setting names one; only the address is where the container is.
  Moving a box near its person inside an environment takes a Durable Object of its own for the container, created with a `locationHint`, not a
  setting of this class.
- **Metering.** Each month's starts and running time, the latest 13, in the object's storage (`box.meter`): durations and counts.
- **Logs.** `box.started`, `box.start_failed`, `box.stopped`, `box.stop_failed`, `box.lost`, `box.reattached`, `box.unavailable`, `box.relay`,
  `box.hook_failed`, `box.view` and `box.signin`, with the platform, the reason or code, counts and durations (`box.started` and
  `box.start_failed` carry the start's `attempt`, 2 for a task's second): never the start, its secret, the image's path, a credential, a
  view's session or its id, a fill key, a seal or an origin.

**The live view** (`src/box/views.ts`, the client protocol's rules 337 to 346). A full device's `view_open` naming a browser task that has the
box is answered with `view_offer`: a one-time session (32 random bytes) that lapses unused after 60 seconds, and a TURN credential minted for
that viewer alone from the Worker secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`, for two hours at most; or `view_refused` (`not_found`,
`unavailable`). The first view sets the box's own credential with `relay_set`, over UDP on 3478 and over TLS on 443; it is revoked once no view is open, and each
viewer's when its view ends. `box.view` logs the box's reach of the relay at `relay_set` (`step: "relay"`) and, as a view ends, the counts of its
relay bridge from `view_close`'s answer (`relay_counts`, `relay_up` and `relay_down`: the bridge's connections and datagrams, and the TURN
messages it carried each way by type), numbers only. The bridge carries the TLS path alone: counts at nought say nothing of the UDP path. The view's connection comes to the edge's `/view`, offering `sylo.view`, `sylo.bearer.` and its token, and
`sylo.viewer.` and the session: the edge checks the token as for `/connect`, refuses a browser's, and passes on the session alone; your Sylo
takes it once and joins the connection to the box's for that view, passing neko's signalling both ways unread. `view_control` holds the task
(`run_update` with `control`), gives that view control, and hands it back, the task reading the page as it is then; `view_close`, the task's
end, the box's stop, the session lapsing and the credential running out end a view (`view_end`). A view of the person's own Chrome is also kept in that Chrome's stored session record (`src/box/chrome-session.ts`), so an instance that restarts under the same extension worker serves it again; a cloud box's views live in the instance's memory alone.
Locally, a Worker without a TURN key offers a placeholder credential with no relay behind it: a box in Docker streams straight to the
developer's machine, to a client that doesn't insist on relay candidates (neko's own page does not).

**Signing in from a device** (`src/box/signins.ts`, the client protocol's rules 591 to 600 and the commands spec's rule 105). When the box
refuses a browser task's call with `secret_field`, the command line asks for a sign-in request: on a page, and then an offered frame and
top-level page, at an `https` address (the person's own never-fill sites are kept on their devices, which refuse them; no list of ours stands in for it), your Sylo asks the box for `fill_offer` on the field
the call named, or the focus, and sends `signin` to every full device's connection of minor 45 or more, never a companion's. The first
device's `signin_answer` is taken (`filling`, with `mine` on its connection), its seal goes to the box's `fill` as it came, and the request
ends `filled` or `failed` with the box's code; the task reads which, then the page as it is now, as the answer to its question. A decline
leaves the task waiting on the person, taking the browser over ends the request `taken`, a newer request, the task's end and the box's stop
end it `ended`, and it lapses `expired` after 9 minutes. The task's end asks the box to drop its fill key (`fill_end`). Requests, and a seal
until the box took it, live in the instance's memory alone: your Sylo holds no key that opens a seal.

**The home kept between starts** (`src/box/home.ts`, `src/box/home-route.ts`; the browser-box spec, rules 171 to 180). The box backs its
home folder up and restores it itself; your Sylo names, for each call, one object of the `BOX_BACKUPS` bucket under its own place (the
object's id, `<its id>/<object>`) and a token of 32 random bytes, and sets them as the props of the `BoxHomeRoute` entrypoint, which the
container's outbound handler calls for `http://home.sylo.internal/` (`ctx.container.interceptOutboundHttp`); the route streams the box's
parts into the bucket and the backup back out, and refuses any other object, token or kind of call. Once the call ended the route is closed.

- **Backups** begin before every park (`beforePark`, waited for up to 10 minutes), at the alarm's look every 20 minutes while calls or coding
  runs held the box, and at the next look after a coding program's sign-in file changed (`home_status`'s `signins`). Only a start whose home
  was restored, or had nothing to restore, is backed up: a browser task's start, which never restores, never puts its empty home over the
  person's. The home's calls go out with no keys held, as the box seals with the `workspace` scope's public key from the person's bundle.
  A kept backup is checked in the bucket at the size the box said, recorded (`box.home`: object id, backup id, size, header size, time), and
  every other object of this Sylo's deleted.
- **A restore** comes before a start's first `sylo computer` call (and a coding run's, through the same hold): your Sylo reads the backup's
  header from the bucket, asks the person's devices for a `workspace` sub-intent (`intent_request`, from client protocol minor 93) and waits 15
  seconds, has the box make a restore key (`home_key`), wraps the key of the backup its record names to it, and waits for the box's restore,
  up to 5 minutes or shortly before the call's slice ends. The call then fails in the commands spec's words for files that are sealed or
  still coming; the restore goes on, and the next call settles it.
- **None is kept** for a dev user's Sylo, which seals nothing (`box.home` with `plain`), where the bucket isn't bound (`no_store`), and for a
  box in Docker, whose requests the runtime doesn't carry (`no_route`): there the home goes when the box parks, as before.
- **The account's purge** deletes every object under this Sylo's place in the bucket, after its box went; a failure fails the purge, which
  the backend asks again.
- **Logs.** `box.home` (the op, its outcome, a code, sizes and durations) and `box.home_route` (the request's kind and status): never a name
  in the home, a token, a key, an object's id or a header.

Until browser tasks start it, the developer route does, on local and staging, with the same bearer token and refusals as `/dev/reset`:

`POST /dev/box/start` starts the caller's box on a 30-minute idle tail and waits for its health, `GET /dev/box` says how it is and asks its
ports once, and `POST /dev/box/stop` parks it now. Each answers `{"box": {...}, "meter": {...}}`: the state (`none`, `unavailable` with a
reason, `running` with what holds it, its start time, tail, health and image digest, or `failed` with a code), never the start or its secret.

```sh
curl -X POST -H "Authorization: Bearer $TOKEN" https://edge.staging.sylo.im/dev/box/start
curl -H "Authorization: Bearer $TOKEN" https://edge.staging.sylo.im/dev/box
curl -X POST -H "Authorization: Bearer $TOKEN" https://edge.staging.sylo.im/dev/box/stop
```

**Locally**, `wrangler dev` runs no container, so a box in Docker stands in. Start one with `apps/browser`'s runner, and give the edge the
address of the broker's port the runner published and the start id and secret it started the box with, in `.dev.vars`:

```
BOX_DEV_URL=http://127.0.0.1:8790
BOX_DEV_START=<the box's SYLO_BOX_START>
BOX_DEV_SECRET=<the box's SYLO_BOX_SECRET>
```

Only a loopback `http` address with a port is taken. `BOX_DEV_NEKO_URL` sets neko's page when it isn't at the runner's default,
`http://127.0.0.1:8780`. The dev route then attaches to that box (`platform` `docker`): a start waits for its health, a stop lets go of it, and
the runner starts and stops the box itself. Without `BOX_DEV_URL` the box is `unavailable` (`not_configured`), and with a value that doesn't
read, `dev_config_invalid`.

## Your Sylo's record

Every event your Sylo's Durable Object logs also goes to its record (`src/recorder.ts`; client protocol, rules 166 to 171), which the person's
own devices read with `diagnostics_list` on a connection of minor 10 or more. The object writes through its own `log` (Workers Logs, then the
record), which it hands to everything it builds; code outside an object (the Worker's routes) logs with `logEvent` alone.

- **One table, capped.** `diagnostics`: the newest 500 entries, none older than 7 days, each with a number never given twice while the
  storage lasts, its time, the event's name and its fields, kept in the clear, with or without keys. It holds only what the frame carries:
  an undefined, a fraction (a cost) or a text that isn't a code is left out, and 16 fields at most.
- **Content-free.** The same rule as the logs: names, codes, counts, durations, flags, kinds and roles. Never a message, a prompt, a
  command's flags or result, an error's message or an id that names the person.
- **The answer.** `diagnostics` goes to the connection that asked alone: 64 entries a page, newest first, and how your Sylo stands: its
  highest minor, its version (`SYLO_RELEASE`, the commit the deploy passes), whether a model is configured, whether it holds keys, and how
  many approval cards, routine cards and routines it has. Asking records nothing and keeps no keys awake.

## Keys and sessions

An account's Sylo (named `<account>.main`) is sealed. When its object starts, it makes a crypto core instance of its own and, in it, a new
activation: a key pair whose public half is the activation key every `welcome` carries (`src/sylo-keys.ts`; crypto objects spec, rules 43 and
102). It holds nothing it can read until a device sends a `session`: a session intent signed for that activation, and the `core` and
`conversation` keys sealed to it (client protocol, rules 45 to 49). The object checks it against its account's key bundle chain, which it keeps
(the heads are public) and takes from the backend the first time and whenever an intent names a newer head, then opens the keys, registers the
intent with the backend, and reads its work: the turns and runs carry on, connections that waited get their sync, and what waited goes out.
Sub-intents for other scopes are taken the same way.

- **What it holds, and where.** The instance, the activation and the released keys live only in the object's instance fields, never in module
  scope: objects of one class share an isolate. The edge's service key signs in an instance of its own.
- **The idle tail.** While keys are held, a timer keeps the object awake. Five minutes (provisional) after the person last sent anything and its
  own work ended, or once the session has ended, it drops the keys and what it read with them, and its presence turns `sleeping`. A restart or a
  deploy drops them too, with the activation: the next `welcome` names a new key. Either way the device signs again silently, and the
  conversation carries on.
- **Rekey.** A message that arrives without keys is stored and acknowledged all the same, sealed to the conversation's public key, and the
  object sends `rekey`; it reads the message once a session comes. It asks the same when a session nears its end while it works, and when a
  session fails in a way a fresh signature mends (signed for another activation, expired).

## Routines while every device sleeps

A routine a device signed (`src/routines.ts`) comes due at the object's alarm, with or without a session, and `src/routine-runs.ts` serves the
latest occurrence whose window is open (key release spec, rules 47 to 51):

1. It checks the routine's newest intent (the root, or its newest renewal with the root as parent) in the background role against its chain,
   the clock and its own cancel records, then asks the key-release Worker over the `KEYRELEASE` binding to redeem it for that occurrence,
   presenting this activation's key.
2. It opens the release as the crypto objects spec's rule 86 checks it, with the Worker's signing key the build's key set carries: staging's
   and production's are built into `@sylo/protocol/keyrelease/key-set`, local's is the var `KEYRELEASE_KEY_SET`.
3. Before anything is opened with the keys, it appends a `release` entry holding the receipt to the person's Unlock Log, under the routine's
   intent and with the receipt (backend API spec, rules 68, 76 and 82). An entry the backend doesn't take drops the release, and the occurrence
   is asked for again; the Worker answers with the kept receipt, and the same entry is sent again.
4. It runs the routine's instructions, sealed to `core`, as a background run of its own (`Runs`, one at a time), whose run and checkpoint are
   sealed to `core` in this object's storage. Its commands read under the routine's intent with the receipt; they ask the person nothing and
   propose nothing that needs an approval. Its answer is your Sylo's message in the main thread, sealed to the conversation's key, or without
   one to its public key, waiting, like a message that came before keys, for the next session to seal it again.
5. The released keys go when the run ends, or when its slice runs out: the next alarm redeems again and carries the run on from its checkpoint,
   as does a new activation after a restart, with a release of its own.

A refusal does what rule 50 says: `not_due` asks again at the occurrence's time, no answer or a failure asks again after 30 seconds, then 1, 2, 5
and 15 minutes while the window is open; `inactive` lists background work as paused and says why once; a cancelled routine is forgotten; an
expired root or a spent budget opens a card asking a device to sign the routine again, as a root within two weeks of its end does once a week;
anything a device can mend lists the routine with `needs`. Without the binding (staging until its key-release Worker is switched on), without a
key set, a backend or a model, an occurrence isn't served, and the routine records why (`no_binding`, `no_key_set`, `no_backend`, `no_model`).
`routines` lists the Worker's storage start and receipt chain head, read from its `state` at each session and after each release. Logs hold codes,
counts and statuses (`routine.released`, `routine.logged`, `routine.ran`, `routine.unrun`, `keyrelease.redeemed`), never an intent, a receipt or
an account.

**Run now** (client protocol, rules 132 to 136): a device's `routine_run` is answered on its own connection, `started` or `refused` with
`unknown_routine`, `stopping`, `running`, `locked` (no session's keys, or none of `core`) or `unavailable` (no backend or model, or the routines' day, the account's day or the week's Sparks stop it, as they stop an occurrence: a button's repeat taps cost what scheduled runs do and no more). A started
run waits in `routine_runs` as a row of kind `now`, already holding its run's limit back of the day (so taps on several routines cannot all pass it together; a row dropped before it began books nothing), which the next alarm serves as it serves an occurrence, but under the session's keys: it
redeems nothing, its commands read under the session's intents and reach the connected accounts only when the routine names `connectors`, and
it leaves the routine's `next`, `last_due`, `needs` and `outcome` as they were. An occurrence due while it waits or runs is skipped. Once the
session's keys go it waits for them, at most an hour from when it started. When it ends, every connection of the person that
says `routine_run_end` is sent that frame (`routine`, `ended`, `said`, no words): `said` is whether the routine's newest message moved since the run began
(`routine.now_from.<id>` holds the mark), which is how a look run that found nothing, and so wrote nothing, is told apart. Logs: `routine.run_now`,
`routine.run_now_refused`, `routine.run_now_ended`, with codes only.

The tests run the real key-release Worker beside the edge in the tests' own Worker (`vitest.main.ts`), against the backend stand-in.

## Connected accounts

An account's Sylo connects the person's accounts at other services and uses them for its commands (`src/connectors/`;
[`docs/specs/connectors/v1.md`](../../docs/specs/connectors/v1.md)); the providers themselves are in
[`packages/connectors`](../../packages/connectors/README.md).

- **Connecting.** A device sends a sub-intent naming `connectors`, then `connect_account`. Your Sylo makes the flow's `state`
  (`<this object's id>.<nonce>`) and PKCE verifier, keeps the flow in its storage for ten minutes with the verifier sealed to `connectors`'
  public key, and sends that device the consent URL. The provider sends the browser to `GET /oauth/callback`, which reaches this object by the
  state's id, takes the nonce once, and answers `303` to the fixed return address the flow named (`CONNECT_RETURN_WEB` or
  `CONNECT_RETURN_NATIVE`), or `400` with a page saying the link can't be used. A phone build whose `hello` named a scheme of its own (`+s.`,
  a staging build's `sylo-staging`) gets the native return in it, where `CONNECT_RETURN_SCHEMES` lists the scheme: the state then ends in it. The code is kept sealed with the flow until a sub-intent is live;
  then your Sylo exchanges it with the provider's client (`<ID>_CLIENT_ID`, and `<ID>_CLIENT_SECRET` for a confidential one), seals the tokens
  in the account's `connection` record, compare-and-set by generation, keeps a sealed copy, and tells every device how it ended.
- **Using.** A handler asks `ctx.connectors.connection(...)` for a connection serving its namespace at the level its action needs. Without a live
  sub-intent your Sylo sends `intent_request` and waits up to 20 seconds. The connection it gets makes the calls itself: the token goes only to
  the provider's API origins, follows no redirect, is renewed under a minute before it expires or once after a 401 (one renewal at a time per
  account), and a refused refresh token lapses the record. No token reaches the handler, a result, an error, a log or storage unsealed.
- **Removing.** `disconnect_account` revokes the grant at the provider where it takes that, then deletes the record.

## Storage

Your Sylo keeps its transcript, the queue of messages waiting for a turn, runs and their mail, notes, pages and checkpoints through the `Store` interface in
`@sylo/loop/store`; `src/store-contract.ts` holds the tests every implementation runs.

- **`SealedStore`** (`src/sealed-store.ts`) is an account's: its SQLite and key-value storage hold envelopes and content-free metadata only (ids,
  numbers, times, kinds and statuses). Each content field is sealed, authenticated, with the released key of its scope's current epoch, under a
  record's context (backend API spec, rule 32): the conversation's messages, runs, mail and checkpoints to `conversation`, notes and pages to `core`. Reading
  needs a released key; without one, only the person's messages can be stored, unauthenticated to the public key, and they wait in storage,
  across restarts too, until a session's keys come. The crypto core then opens each and seals it again, authenticated (`Activation.sealWaiting`),
  so its words never reach JavaScript on the way, and it goes to the outbox like any message. One the keys held don't open (a session that
  doesn't name the epoch it waits under) keeps waiting, left out of what the turns read.
- **The outbox.** Messages, erasures, notes, pages and the profile are the backend's records: each authenticated envelope is queued in the same
  transaction that stores it, and after each turn and run, and when a session comes, they go to the backend as changesets of up to 100 under the
  live session (`src/outbox.ts`), each kept with its idempotency key and body until the backend answers, so a retry sends the same bytes. A
  refusal that says nothing about the changeset (the network, the backend, the intent) keeps it for the next try. A version conflict drops only
  the changes it names and sends the rest again; any other refusal drops the changeset, logged. Four kinds of change are the exception, and
  none of them is dropped (below): a note's, a page's, the setting's for what your Sylo keeps, and an erasure's, which are its own record and
  the delete of each message it took out. A message's put and the profile's are still dropped by a refusal for good, except for storage: `quota_exceeded`
  drops nothing. What fills the Drive (a file record, an app's saved items) is parked in the outbox (`parked_at`), out of the send queue so it holds nothing
  behind it, and offered again when room may have returned (the daily look, a delete, a balance that carries more); a chat message, a note or a journal change
  goes again at once, which the backend takes while only the plan's room is gone (backend API spec, rule 39.6), and is parked only when the records' sub-cap or
  the day's cap of log entries refuses it alone.
- **Notes** are records of `core`, `<store>-n<id>`, each sealed with who wrote it, its topic, who or what it is about, the import it came
  from and its own version (payload 2; a payload 1 note, from before notes could change, reads as your Sylo's). The `notes` table keeps
  beside each envelope only ids, numbers and times: the record's version at the backend, the note's own version, when it was removed, and
  an import's id.
  - **Who or what a note is about** is `about`, a member added to payload 2: one to three subjects in order, the main one first, each a
    `name` (a topic's rule: one line, trimmed, at most 48 code points) and a `kind`, one of ten fixed words (`noteSubjectKinds` in
    `@sylo/protocol/client/frames`, handed on by `@sylo/loop/store`: person, pet, place, event, project, decision, work, org, interest,
    concept). A note about nothing has no such
    member and seals as it did before, a payload from before reads as about no subject, and one whose subjects the store would refuse
    reads as about none, never as half of them. Names and kinds are the person's content: they are sealed inside the note and held
    nowhere else. No column, table, key-value entry or log line says one, and what is left of a removed note holds none.
  - **A subject has one spelling and one kind.** Which subject a name is, is the name as the person's left-out topics are compared (client
    protocol, rule 160), with each run of white space made one space (`subjectKey`). The first kept note to name a subject sets how it is
    spelled and what kind it is; a note that names it after, added, edited or put back, under whatever spelling or kind, is kept with
    those and answered with them, an edit of the first note itself included. Once no kept note names a subject it is free, and the next
    note to name it sets both anew. "you" and "me" name no subject, and a note names none twice. `subjects()` lists those in use with how
    many kept notes name each, and `search` also finds a note by a subject's name.
  - Nothing beside the notes holds that: the spelling and kind a subject is kept under, and the list of those in use, are read from the
    kept notes, each opened, in the transaction that writes a note naming a subject. So no second copy can fall behind after a removal
    that opens no note, a history read back, or code from before subjects. It costs an open per kept note, as an import's comparison of
    lines does; a note that names no subject opens none.
  - Code from before subjects reads a note that has them as one without, and seals it again without them when it changes it. So once a
    note names a subject in an environment, its edge must not go back past that change: roll forward instead.
  - A **correction** seals the note again under its record's next version. A **removal** takes its words out of this storage at once: the
    row keeps what is left, sealed, which says where the note came from and holds none of its words, for the ten minutes it can be put
    back; after them no put-back is taken, and the row goes with the next change of any note (nothing runs between changes). A note
    removed with its import or with everything leaves no row. The newest id's row is the exception to both: it stays until a note follows
    it, so the id isn't given again, and one removed by its id still says where the note came from until then.
  - At the backend a removal is a delete (backend API spec, rule 38), which the backend logs in the person's Unlock Log. The one exception is
    the newest id ever given: a listing leaves deletions out (rule 45), so a history read back from one wouldn't know that id was given, and
    would write its record's first version twice (rule 31). Its record is overwritten with what is left of it instead, and deleted once a
    note follows. The backend holds at most one such record, and it holds no words.
  - One change of a note waits unsent at most: a newer one takes its place and its version, and stays apart if that one was, so replaced
    or removed words that were never sent never are. A changeset already made and not yet answered is no exception: the note as it is now
    (its new words, or what is left of it, with its delete after) takes its put's place there under the same version, and the changeset's
    body is made again under the same idempotency key, so the old words leave this storage at once and aren't posted again. The backend
    applies one body under a key and refuses another (`id_reused`, backend API spec, rule 39): when it had taken the first body, at a try
    whose answer never came or while the note was changing, the outbox takes that changeset's other changes as done and writes the note
    again under the version after. A changeset counts each put of a note as 16384 bytes at least, so what the note becomes always fits.
  - **No refusal drops a note's change**, since a correction or removal that didn't land would leave the backend the words the person took
    back. While the backend can't write the Unlock Log entry (`log_unavailable`), the changeset waits. After a version conflict the note as
    it is now is sealed again under the version after the backend's and sent again; a delete whose version did follow has nothing left to
    delete, and ends. After any other refusal (an epoch no longer writable among them) it is sealed again under the current epoch and sent
    apart, in a changeset of its own after everything else, so what refused it can't take another record's change with it; refused again,
    it waits for the next try, and the history lags (client protocol, rule 67) until the backend takes it.
  - A history read back opens each note at the version the backend holds, so its newest words come back and its next change follows; a
    removed note doesn't come back, and the newest id's leftover does, so the next note takes the id after it. Notes of an earlier store
    stay at the backend as they are, as its messages do. No history is read back into a storage that already gave a note an id
    (`not_empty`): its ids would go to other notes.
  - At most 2000 notes are kept; the store refuses more. It checks every note it is handed, whoever calls: words of 1 to 2000 code points
    once trimmed, a topic of one line of at most 48 (no line break of any kind, no other control character), an import's source a fixed
    word and its batch an id, and at most three subjects, each of a known kind and a name held to the topic's rule.
  - **Your Sylo's own commands** change and remove a note (`sylo note edit`, `sylo note remove`; commands spec, rules 51 to 55) through
    the store `src/cli/context.ts` hands them, in any work: a turn, a task and a routine's run alike. No change or removal is counted, in a
    turn or a day, and none is refused for a count; the account's spend ceiling is what bounds work. A command's removal is the store's `removeSeen` of one note: by its id, which is the removal that
    leaves a put-back, at the version the command read, which the store checks in the step that removes. A change's new words are
    always your Sylo's. The store commands are handed is the one that tells devices (`NotesDesk.announcing`, below), so each correction
    and removal a command makes is told to every connection with the turn, its thread and the words before, and reaches the backend at
    once; a call that was refused or changed nothing tells nothing.
  - **The subjects your Sylo names** (`--about kind:Name` on `sylo note add` and `sylo note edit`, `sylo note subjects`; commands spec,
    rules 59 to 63) reach the store through the same `commandStore`, as a new note's origin or a change: held to Leave out with the words,
    and checked by the store, whose refusals the model reads in one fixed sentence for each kind (`SUBJECT_REFUSALS` in `packages/cli`),
    none holding a name. A change of subjects alone is a change like any other, told to every connection; with remembering off it still
    goes, since it adds no note.
- **Pages** (Mepedia's) are records of `core`, `<store>-p<id>`, one per subject a kept note names and one for the person (`person/you`).
  A page's id is sixteen random bytes the store makes, never derived from a name; its address (`type/slug`) and title are sealed fields.
  Its article is the only thing anyone writes, Markdown in the grammar of `packages/mepedia`; facts, links, the infobox and the summary are
  read from it on each read (`deriveArticle`) and never kept. Sealed with it (payload 1): the address, the title, who wrote it last (`you`,
  `sylo`, `import`), when, its pin keys and a count of pin conflicts. The `pages` table keeps beside each envelope only its id, when it last
  changed, the record's version at the backend and the page's own. `PageStore` (`@sylo/loop/store`) gets a page by id or address, lists them
  most recently changed first a page at a time, writes a whole article at a version, and removes one.
  - **One gate** (`@sylo/loop/page-gate`), which both stores call in the transaction that writes; nothing else writes a page but the
    forget cascade below, which only takes away. The article is text, not empty, at most 128 KiB (a notice at 32 KiB), and parses. Every
    citation is spelled `[^n<id>]` (a kept note of this store) or `[^t<seq>]` (one of the person's messages in the main thread, which no
    erasure can take), exactly, since the forget cascade also cuts `[ ^n4 ]` and `[^N4]`; each resolves in the same transaction, and a note
    a write newly cites names the page's subject (`subjectKey`), or on the person's page names none or is theirs. What your Sylo or an
    import adds (rows and blocks not there word for word before) is cited, a heading it adds stands over something cited, and on a
    person's or a pet's page it states nothing personal of somebody else (a simple port of the earlier implementation's subject check: a
    personal fact's row linking another person, a sentence opening on another person and saying something personal without naming the
    page's subject). Out of the person's own turn, what your Sylo or an import adds cites notes, never a message: a message names no
    subject the gate can check, so what the subject check misses still leans on a note about the page's subject. Remembering off refuses your Sylo's
    page writes; words your Sylo or an import adds, and a new page's title, are held to Leave out; a setting that can't be read refuses
    both. The person's own words are theirs. Refusals are `PageRefused`, a fixed code with at most a line number and a citation's ref.
  - **Pins.** A write of the person's, or of your Sylo's in their own live turn (`ownersTurn`, ADR-344), pins each claim it changes: a
    fact, a link, the lead or a `##` section, set, changed or taken away; at most 200 keys. Any other write is held to them: a pinned fact
    or link keeps what the article says (a list kind may be added to), a claim the person took away stays away, and a pinned section keeps
    its words first, though more may follow. A pin is a key alone: what it holds is what the article says now. Each place held is counted
    on the page and handed back once (`held`) so a receipt can show the proposed words live; none of them is kept.
  - **The address** is the subject's kept spelling folded (`slugify`) under its kind; when another page holds it, the slug with the lowest of
    `-2`, `-3` and on that is free, so `José` and `Jose` get `person/jose` and `person/jose-2` in the order their pages were made, and no
    subject gets `person/you`. A rename (the relabel pull request) will move a page to the address its new spelling folds to, and point
    links at it with `renameTarget`.
  - **The forget cascade.** Removing notes, by id, as seen, with their import or up to an id, cuts what cites a removed note from every page
    in the removal's own transaction (`forgetCitation`): the page takes its next version and goes through the outbox like any change,
    queued before the note's own, a pin whose claim was cut goes with it, and a page left with no article and no pin is removed. A
    **correction** does the same, since it keeps only the new words: a note's new words cut it from every page that cites it, and a subject
    taken off it cuts it from that subject's page (a topic alone, or a subject added, cuts nothing; `pagesCorrected`). A page that can't be
    opened for want of a key throws, so nothing changes until the key is there; one that will never open or doesn't read as a page goes
    whole, so no note's words outlive it. To find what to cut, the store keeps in this object's memory only, never at rest, which note ids
    each page cites, each entry standing for the exact envelope it was read from; a page changed since is read again. A note put back brings
    nothing back: what was cut was never kept.
  - **A removal** takes the row and its words out at once and queues the record's delete; what is left of a removed page (its id, when it
    went, its version: no word) is sealed only to take a put's place in a changeset already made. One change of a page waits unsent at most,
    and a changeset already made is made again under its key with the page as it is now, as for a note. **No refusal drops a page's
    change**, with the notes' treatment throughout; a changeset counts each page's put as 400 KiB at least (`PAGE_ROOM`).
  - A **history read back** opens each page at the version the backend holds; one page a subject and an address comes back, and what is
    left of a removed page or a second page for a subject has its delete queued. A page's change and its note's can reach the backend in
    different changesets, so each page read back is then cut of what leans on nothing kept now (a note not kept, one whose words changed
    after the page last did, one that no longer names the page's subject, a message that isn't there), sealed again and queued. No history
    is read back into a storage that keeps a page.
  - At most 2000 pages are kept. A device lists, reads and writes them over the wire (below), and your Sylo with `sylo page` (next);
    no screen draws one yet.
  - **Your Sylo's commands** (`sylo page list|read|write|correct|forget`, commands rules 64 to 71; `src/cli/context.ts`). A turn's,
    a task's and a routine's run's commands read and write pages through `PagesDesk.announcing()`, and no write, correction or removal
    is counted. The writer is always your Sylo, with `ownersTurn`
    true only while `Turns.ownersTurn` says the turn has read a message of the person's (not a turn their reaction started or handed
    on to, nor one only a card's outcome started): then the write pins what it changes and may cite the message the turn answers,
    which `[^said]` names (the command line refuses any other message on a line the page doesn't say already). What the gate refuses reaches the command as `PageWriteRefused` (a code, a line, a citation), which it says in fixed words.
    A turn's store sends `page_receipt` (client protocol, rules 201 to 203) after the telling of each change it made: the page, its
    version, `made`, `written` or `forgotten`, the turn, its thread, the message it answers and how many places pins held it.
  - **The index** in MEMORY.md names, for a subject with a page, `page` and the kinds of fact its article states (`indexKey`, never a
    value), and is made again when the notes, the pages (the desk's telling time) or the topics left out move on. It reads every page
    once per change, never per message.
  - Both stores tell a watcher (`watchPages`) of each page they keep, change or remove, whichever way (a write, a removal, the forget
    cascade, a correction's cut, a read-back's repair), from inside the step: the page's id, and for a removal the version it took. No
    word. The step may still be undone, so the watcher reads each page again before saying anything of it.
- **Notes on the wire** (client protocol, rules 137 to 153; `src/notes.ts`). A device lists the notes a page at a time and changes them
  with ops, which the object carries out on that store in the order frames arrive.
  - Every change, a device's or your Sylo's own (`sylo note add` in a turn, a task or a routine's run; `sylo note edit` and
    `sylo note remove` in a turn the person is in), sends `note` to every connection of
    minor 7, then `notes`: how many notes there are, a time that stands for the latest change, and the time before it, so a client knows
    whether it missed one. Your Sylo's own corrections and removals carry the words before in that frame, once; nothing keeps them.
  - A turn's change names the turn (client protocol, rule 172): the id the turn was started with, which each delta and each message
    that turn writes carries too, so a device shows the change with the reply it was made in, never with the next turn's. A run's
    deltas carry the run's id, as its messages always have. The name is on the frames alone: the transcript keeps a message as it did.
    For a replay to name a message as it was named live, `src/turn-names.ts` keeps the seq, the side thread and the turn of the latest
    200 messages turns wrote, in the object's key-value storage, content-free; an erased side thread's go with it. A connection of an
    older minor is written the same frames without the names (`forMinor` in the protocol's codec).
  - A note's subjects (client protocol, rules 179 to 185) are on a listed note, its `note` frame and your Sylo's words before, as the
    store keeps them, one spelling and one kind a subject, so a device that sent another spelling is told the one kept. A device's
    add, correction and put-back hand theirs to the store; before the store is asked, `checkedAbout` (the store's own rule) refuses a
    subject it wouldn't keep with the store's code (`about_name_empty`, `about_you`, `about_twice`), and the log holds the code alone.
    A page's 16000 code points count the names. A connection of an older minor is written the same frames without them, and an op
    from it that carries them is refused; a correction from it, which names none, leaves a note's subjects as they are, but its
    put-back brings a note back about nothing: what is left of a removed note holds no subject, so there is none to give back.
    No frame lists the subjects in use.
  - **Filing an import** (client protocol, the op `notes_label`; `src/note-labels.ts`, `@sylo/loop/import-labels`). A device asks,
    once an import has landed, for that batch's notes that name no subject to be filed. The op is checked in frame order like any
    other (keys, remembered, the minute's 60, the store's marker), one filing goes at a time (`labelling` for another op meanwhile),
    and it is answered when the filing ends, on every connection that sent it; `done` is remembered as any op's. The pass itself runs
    outside the frame order, so its model calls hold up no frame: it reads the batch's notes (at most 2000, in id order) and the
    subjects in use in one step, leaves out a line that matches a left-out topic (it goes nowhere, the model included), calls the
    model once a chunk of 50 lines or 8000 code points (the same module and privacy routing as turns, no tools, temperature 0,
    metered as `model.call`), and writes each chunk in a step of its own with the setting read again. What the model answers is
    data: one strict JSON shape or thrown away whole, each subject held to the store's own rule, its name written in its own line as
    whole words (`leftOutBy`'s matcher), a letter or a digit in it, not the person by another name ("myself", "the user"…), nothing
    no screen draws in it (comparing would look past a zero-width or tag character), no left-out topic for the name or, read again,
    for the line, three a line. Each note filed is the store's edit of subjects alone, author
    `import`, from the version read, so the one spelling and kind a subject, versions, the outbox and history hold, and a note the
    person changed meanwhile is passed over; it is told as a device's change. Once the store has another marker than the one the
    batch was read under (a history read back), nothing more is written. `done` counts the batch as it stands at the end (its notes
    that name a subject, whoever filed them), so a resend after a restart that lost the remembered answer says the same. A failed call, or an answer thrown away, misses its
    lines, and so does a call that throws, which also ends the pass; filing nothing at all is refused `label_failed` and changes
    nothing. A filing keeps no count or cap of its own, a day's or a pass's: its model is built on the account's guard
    (`this.#spend.as("mepedia")`), the one limit, and a call that guard refuses as the account's day is used up (`day_limit`) sent
    nothing and ends the pass quietly, its lines and the rest missed, nothing reported. None of it
    counts against your Sylo's own caps on changes; remembering off doesn't stop it, since it adds no words. `notes.label` logs counts,
    spend and duration; nothing of a line, a name or the model's answer is stored, logged or reported. The lines go to the model
    provider as the notes do when your Sylo reads them in a turn.
  - **Filing what your Sylo kept** (client protocol, rule 151; `fileKept` in `src/note-labels.ts`). A note your Sylo keeps in a
    turn or a run naming no subject (the model left `--about` off) waits in the object's key-value storage (`notes.unfiled`: the
    note's id, the version it was kept at, the store's marker, and the turn's name, thread or run's id it was told with; no word of
    it), at most 100, the newest (`notes.unfiled_over` logs how many older ones were let go). The turn's or run's end marks its
    notes there; a turn between its slices, or a routine's run that goes on, marks nothing. When a turn or a task's run ends, one pass
    files everything marked, apart from the frame order, as an import's filing is; a routine's run is only marked, as its keys go with
    it, and its notes go in the next pass. The same module, instruction and checks, and no count of its own: the account's guard
    bounds its calls as it bounds an import's. It reads only a note still at the version it was kept at, naming no subject and of no import, under the
    same marker, so a note the person or your Sylo changed since is never filed over; and it takes what waits as it starts, so no
    note is ever sent twice, whatever the model answered or a failed call missed, and a note kept meanwhile waits for the next
    pass, which runs once that one ends. A pass that made no call (no keys, the setting unreadable) puts what it took back to wait,
    and so does one the account's day stopped, for the chunks it never sent. Each note filed is the store's edit of subjects alone, author `sylo`, told as the change
    that kept it was (`cause` `turn` with its `turn` and thread, or `run` with its `runId`) with the words before, so Chat's
    "Remembered" for it shows who it is about. Where no model is configured nothing is read. `notes.file_kept` logs counts, spend
    and duration.
  - **First articles and their upkeep** (`src/page-articles.ts`, `@sylo/loop/page-articles`; no protocol or commands minor). Your
    Sylo writes the article of a page once the notes that name its subject make a page (`isPageWorthy`: one note for a person or a
    pet; two for a place, a project, an event or a decision, or one at importance 0.6 or more; three for an organisation, a work, an
    interest or a concept, or one the person wrote; and never for a subject whose every note is a preference, a favourite beer being a
    fact and no subject), its own page once a note names no one and its Sylo's page once a note names it, most notes first,
    and writes it again when those notes change. A page it wrote that its notes no longer make (before this rule a page was made of
    any one fact) is removed on a pass (`retired` in `pages.articles`), with its About and sources, told as any page change: the notes
    stay, so the facts are still the person's, and the pass makes it again if its notes come to make one. The person's own pages and
    their Sylo's and the guide's are never retired. Only a page not made yet, or one your Sylo wrote last with no pin, is written: a page
    the person wrote (or imported) or one holding a pin is theirs and left alone, and one they edit while the call goes is found
    changed and left as they wrote it. A pass reads every note and page in one step; what each article was written from is a
    fingerprint of the page's id and its notes' ids and versions, kept in `page_articles` beside the store (no word), so only the
    pages whose notes changed since are written. Each takes one model call outside the frame order (the filing's module and routing,
    temperature 0, `model.call`) under a fixed instruction, the subject, its newest notes (at most 40, 12000 code points) and the
    other pages it may link fenced as data (the instruction shows one short article in the exact shape); then deterministic checks
    on the article as `@sylo/mepedia` reads it, which repair first and refuse last: each fact row or sentence that cites nothing, cites
    a note it wasn't given, links a page it wasn't given, holds a capitalised name or a number no note it cites holds (read as a reader
    would: openers, pronouns, possessives, hyphens, "12 May" as "May 12", "3pm" as "15:00"), or changes a quotation is dropped; so are
    link rows, titles, code, quotes and tables, the lead's sentences before the first that opens with (or else names) the subject, and
    whatever is past 10 rows, a lead of 3 sentences, 3 sections of 5, or 6 KiB. What is left is written when it holds a cited lead
    sentence or two cited rows. A gate refusal that names a line (`uncited`, `foreign_subject`) drops that block and writes the rest,
    checked again, before any further call; an answer with nothing valid left, or a gate refusal dropping can't settle, is tried once
    more with the problems named (a code, a line, a ref); a second failure passes the page over until its notes change, or until the
    checks' version does (`page_articles.checks`), when it is tried once more. The write is the store's own, through its gate, as your Sylo's out of the person's
    turn (held to pins, the setting, Leave out), in the frame order, and told as any page change (rule 190); Chat gets no receipt, as
    rule 201's receipt names a turn and a message and this has neither. A pass comes due 2 minutes after a filing that filed notes or
    a turn or a run ends (pushed back by each, never past 10 minutes from the first), and a day after the last pass, on the object's
    alarm after the work it drives; never while a turn or a run works (it waits 2 minutes more); without keys it waits for the next
    session, and where no model is configured nothing is ever due. A pass writes at most 24 pages and the rest come due in the next; the
    calls have no day of their own: each goes through the account's guard, and a call the account's day refuses ends the pass (`spent`),
    outside every turn's own budget. `pages.articles` logs counts (what was dropped by why, `dropped_*`, and answers refused whole, `rejected_*`), spend and
    duration; nothing of a note, a page or a name is logged.
  - **No web on a page of notes.** The desk writes no About and reads no search or article for any page: a page holds what the person's notes
    say. A page of ours that still carries web rows (an old About) is written again from its notes at the next pass; the gate still takes a
    web citation from the person's own write or from a turn in which they asked for one (`PageWriter.aboutAsked`).
  - **The person's own words around a fact** (`src/page-passages.ts`, handed to election by the desk's `passages` host member, `MEPEDIA_WRITER=2`):
    for a fact whose first quoted source is one of the person's own messages (`theirWords`), the message cut to 1,200 characters about the quote
    (at most 3,000 facts opened per election, 100 messages a request), which the second writer reads beside the fact. Content: never logged.
  - **A picture for a new public page** (`src/wikipedia-pictures.ts` and `src/wikipedia-picture.ts`, `@sylo/loop/page-wikipedia`; no protocol or
    commands minor). Once a pass has written its dirty pages, up to 4 pages of a public kind (place, organisation, work, interest or
    concept; never a person, a pet, the person's own page or their Sylo's, nor a name that is the person's own or a being's, nor a left-out
    topic) that hold no picture and were not looked up lately are looked up by title on Wikipedia: no model call and no search. Four plain
    requests through the guarded fetch, held on every hop to `en.wikipedia.org` and `upload.wikimedia.org` (https, no port, no credentials; a
    redirect elsewhere is refused), each with a byte cap (64 KiB; 32 KiB for the picture, which is all the cleaner takes) and the lookup as a whole 6 seconds: the page summary
    (`/api/rest_v1/page/summary/<title>`), the thumbnail it names at 250 points wide (120 if too many bytes) together with the article's categories (`prop=categories`; a page in `Living people` or any year's births or deaths is a person's and gets none, as does one whose categories can't be told), and the file's licence
    (`/w/api.php`, the file's name alone). The match is confident or there is no picture: a standard page (not a disambiguation page) whose
    title is the page's title, whose short description agrees with the page's kind and is no person's (the person test is made for every kind: a birth or death, a role such as mayor or actor, a lifespan), with a JPEG thumbnail; a logo's PNG is none (JPEG only for now). The file's licence answer must be for the same file (a name holding `|`, `#`, `<`, `>`, `[`, `]`, `{` or `}` is asked for no licence).
    The picture is made again by the picture cleaner (`@sylo/loop/picture-clean`, which refuses a file that is no JPEG, over 256 points either
    way or that will not decode) and added with `PictureStore.add`, which keeps it only while the page holds none, in the store's own step, so a
    picture the person picked, even one picked while the lookup went, is never replaced; it is sealed with its credit (the article's address, the
    licence and the author), told to every full device as a picked one is, and replaced, credit and all, by a picture the person picks later.
    A page is looked up once: a hit or a page that held a picture, or on which the person put a picture or from which they took one (the picture desk tells), is never looked up again (so a picture the person takes away stays away), a
    miss, or a store with no room for it, waits 30 days (and a person with no room for another picture spends no lookup), a failure of the service or the network 6 hours (`page_pictures_looked`, page ids and times only, forgotten when the page is gone). No count holds lookups back:
    a pass takes four pages and the next the rest, and a 429 or a Retry-After from Wikipedia rests every lookup of the object's until the time it names
    (`wikipedia-rest.ts`, held in memory). Privacy: the title of a public page goes from this object to
    Wikipedia, never from the device, with the fetcher's own user agent and no account, device or note identifier; the pages elected are only
    those a name test passes. `pages.wikipedia_pictures` logs counts, a code and durations: no title, address or byte.
  - `notes` also names the store: a random marker in the object's key-value storage, made anew when the storage starts again or a history
    is read back into it, one that holds nothing but the person's setting too, since `keeping` carries the same marker (rule 176). A note's id means something only under it, so every frame that names a note names the marker too, and one that
    names another is refused (`stale`). A correction and a removal by id also name the version the person saw, and one made from an
    older copy is refused (`changed`) with the note as it is: the store removes the notes named in one step, all at the versions named
    or none (`removeSeen`).
  - A telling that fails after a change is reported and never fails the change: the op is answered and remembered, the command returns
    what it changed. The time that stands for the latest change has moved on in the storage by then, so the next `notes` a device reads
    doesn't follow the one it holds, and it lists again.
  - An op answered `done` is remembered for a day in the `note_ops` table: its id, when, and its answer, which holds ids and counts and no
    word of a note. Sent again, it is answered as it was and changes nothing. The newest 4000 are remembered: past that the oldest is
    forgotten, never an op refused, so a flood can't keep the person from correcting or removing a note. 60 ops are carried out and 300
    lists made in a minute for one person, and past either the answer is `busy`.
  - Without keys every notes frame is answered `no_keys`, nothing is read and nothing of the op is held, and the devices are asked for a
    session. The outbox goes after each change, so a note changed from a device reaches the backend without waiting for a turn to end.
  - A note a device adds to a storage that holds no message makes that storage's history its own, as a message does: no history is read
    back over it. One read back into a storage that gave no note an id yet names another store, and every device is told.
- **Pages on the wire** (client protocol, rules 186 to 195; `src/pages.ts`). A device lists the person's pages most recently changed first,
  fifty at a time, each line who and what the page is (id, address, title, version, who wrote it last, when) and how many bytes its
  article holds, never a word of it or anything derived from it; reads one page whole by its id or address (the article as the store
  keeps it, its version, and how many pins and pin conflicts it has, as counts); and writes or removes one as the person.
  - The person's edit is the whole article and the version they drew it at (0 for a subject's page, or theirs, not made yet), handed to
    `PageStore.write` as `you`, so the gate pins what they changed. Its answers are the store's: done (the page's id and version, with
    `long` at the notice size), `changed` after that device alone is sent the page as it is (nothing is merged), `gone`, and each of the
    gate's codes with the line or the citation it names. A removal names the version too; the notes the page cites stay, and the
    person's own page can lose its article like any other (a later edit makes it again).
  - Every page the store changed, by the person's edit or by the cascade of a note's removal or correction, is told to every connection
    of the minor that added pages: a `page` with the line as it is now, or gone at the version its removal took, then `pages`, a count and
    a time that follows the one before, as `notes` does. A cascade's pages are told after the notes' own frames. A change of more than
    100 pages (forgetting everything) is told by a `pages` that follows nothing, so each device lists again. `pages` is in the sync and
    names the notes' store marker: an edit or a removal names the marker it was drawn under, and one under another is refused `stale`,
    so a version a lost storage gave never stands for another page's words.
  - Ops are counted with the notes' (60 a minute, and 300 lists and reads, of which at most 10 reads by address, since finding a page by
    its address opens every page), remembered for a day in the `page_ops` table (an id and numbers, no word) before any connection is
    told of the change, and answered `no_keys` without keys, as the notes' are. A connection of an older minor gets and sends no page
    frame.
  - An article runs to 128 KiB, so `page_edit` and `page_article` may be longer than rule 1's frame, up to 1 MiB; every other frame isn't.
  - Logs hold the frame type, outcome, code and counts (`pages.op`, `pages.list`, `pages.get`, `pages.unsendable`, `pages.untold`).
- **What Sylo keeps** (client protocol, rules 155 to 165; commands spec, rules 56 to 58; `src/keeping.ts`). The person's one setting:
  whether your Sylo adds notes (`remember`), whether devices show what it noted (`say`, which nothing here acts on), and the topics it
  leaves out (`leaveOut`).
  - It is one record of `core`, `<store>-keeping`, payload 1: the setting, when it was set, and `rev`, its own version, which devices
    name when they change it. The `keeping` table holds the envelope, the record's version at the backend and `rev`, and nothing of the
    setting in the clear. A dev user's store keeps the same payload unsealed.
  - A device sets it whole with `keeping_set`, from the version it changed; from any other version nothing changes and that device is
    shown the setting as it is. Every connection that reads the setting is told of each change, and reads it in its sync. Without keys a
    set is answered `no_keys` and nothing of it is held.
  - `keeping` carries the notes' store marker, and a `keeping_set` names the one its version was read under (rule 176): one under
    another marker is refused `stale` before the setting is read, so a set a device kept across a lost storage never lands on whatever
    setting has that version number in the storage that followed. A connection of the minor before names none and is taken by its
    version alone, as it was. Whenever a history read back makes the marker anew, `keeping` is sent again to every connection in
    sync, also when no setting was read back: a device that went on holding the marker before would have every change refused.
  - It is enforced where notes are written. The store every command is handed (`commandStore`, `src/cli/context.ts`) reads it in the
    step that writes: with `remember` off `note add` is refused; a new note, or a change's new words or label, that match a left-out
    topic are refused, and so is one where the name of a subject it says the note is about matches; and while the setting can't be read
    both are refused, since nothing is guessed. A device's `notes_import` holds
    back the lines that match and counts them in `leftOut` (`src/notes.ts`). What the person types themselves is kept whatever it says.
    Matching is `leftOutBy` in `@sylo/protocol/client/keeping`: written words, whole, without case; never meanings.
  - Notes kept before a topic was left out stay and are still read. The topics are in every prompt, in one line (`packages/loop`,
    `prompt.ts`), so the model provider receives them; the line is advice, and the store is what refuses.
  - The outbox never drops a change of it, as it never drops a note's: it waits on `log_unavailable`, is sealed again under the version
    after the backend's on a conflict, and is sealed again and sent apart on any other refusal. When what is kept of it doesn't open
    to be sealed again, its change stays in the outbox as it was made, apart, so it holds up no other record's. A lost storage reads
    it back with its history, a history of nothing else included, and tells the connected devices. The history's store is chosen by
    its messages, erasures and notes, never by the setting; the setting read back is the one last set, whichever store's record
    holds it. A record of it that can't be read as a setting is read back as it is, and the setting is then unavailable until a
    device sets it again: never the default. A change that hadn't reached the backend when the storage was lost is lost with it: the
    setting read back is the one before.
  - Matching takes out what no screen draws before it compares: the code points a topic may not hold, and every other control and
    format character but white space, which a note's words may hold.
- **The brief** (`src/brief.ts`, `src/home.ts`; the record in `packages/loop`, `brief.ts`). A few lines your Sylo is given everywhere it
  works, in the prompt's USER.md slot: five fixed sections (identity, safety, instruction, communication, autonomy), each line one line
  of the person's words or your Sylo's, saying who wrote it.
  - It is one record of `core`, `<store>-brief`, payload 1: the lines, the tombstones and `rev`, its own version. The `brief` table holds
    the envelope, the record's version at the backend and `rev`, and nothing of a line in the clear. A dev user's store keeps the same
    payload unsealed. A line's id is the brief's version when it was added, so no id is given twice.
  - The person's lines are pinned: your Sylo's edit or removal of one answers `pinned`, and a line the person changes becomes theirs. A
    removal leaves a tombstone with none of the words (where it was, who wrote it, when it went, who removed it); its id answers
    `removed` from then on, so nothing writes over it blindly. A change still waiting unsent is sealed again in its place, and one in a
    changeset already made and not yet answered takes its put's place there under the same key, as a note's does (its put is counted at
    `BRIEF_ROOM`, 32 KiB), so a removed line's words leave this storage at once and are never posted after.
  - It is bounded by its slot: a change that would not fit USER.md's 320 estimated tokens answers `full`, a line holds at most 80, so
    three of the longest fit in any script and the whole brief is always in the prompt. `pnpm prompt:measure` renders it at its fullest.
  - The desk (`Sylo.brief()`) has one way in per writer, so who wrote a line is never taken from a caller: `person()` for a device's
    frames, in their order (add, edit, remove, mend); `sylo()` for your Sylo's commands, beside the frames, each change one step (add,
    edit, remove; it can't write as the person or start the brief over). Your Sylo's lines are held to the keeping setting read in the
    step that writes (no new line while remembering is off, no line holding a left-out topic, nothing while the setting can't be
    read); removing is never stopped; the person's own lines are kept whatever they say. A time no kept brief could be read with is
    refused (`bad_time`).
  - The outbox never drops a change of it, as it never drops the setting's, and a lost storage reads it back with its history, the one
    written last, whichever store's record holds it. One that can't be read is unavailable, never empty, until the person starts it
    over (`mend`). Download your data writes it to `data/brief.jsonl`.
- **The index of the notes' subjects** (`src/home.ts`; `packages/loop`, `subject-index.ts`). Each turn of the conversation's prompt
  holds, in MEMORY.md, up to 30 of the subjects the notes name, those whose page the person set to "a lot" first and then freshest first (each note counts for 1 when written and half every 60
  days, summed per subject), each as `kind/Name — holds: N notes`: names, kinds and counts, never a value or a note's words, since a
  value in front of every turn is read as said about whoever the turn is about. A subject whose name holds a left-out topic is never
  in it, and while the setting can't be read there is none. Background tasks and routines' runs get the brief and not the index. The
  provider receives the names, as it does through `note list`.
  - Both slots are made in the object's instance and only when what they are made from changes (the brief's desk, the notes' stamp,
    which every change of a note moves, the topics left out, a history read back), never per message, and go with the keys. Time
    alone never reorders the index: every score falls at the same rate.
  - Two numbers count the turns that searched the notes and, of those, the ones in which no search found a note (`src/note-searches.ts`):
    the share of those is what says a search by meaning is worth building. Never a query or a result.
- **Dated facts and Lately** (client protocol, rules 486 to 492 and 1015; `src/home.ts`; `packages/loop`, `lately.ts`, `recall.ts`).
  A fact your Sylo keeps may name the day it is current until (`until`, sealed beside `day` and `claim`; the sweep is told each message's day and works an
  `until` out, validated against it, and `sylo note add --until` sets it). Nothing is faded for its age and the server never archives a fact: past its `until` a fact
  leaves Lately and the brief, and recall still finds it, a little lower and with the day on its line. A replaced fact is archived with `replacedBy` and the
  day it was replaced as its `until`, and stays in recall and search; only the person's archive leaves a fact out. The conversation prompt's Lately
  slot (at most 320 tokens, code only, no storage) and the feed planner's `<lately>` block hold the same lines: dated facts in the next 14
  days, open to-dos, tasks going and facts changed in the last 3 days, never a sensitive, faded, left-out or imported one. Made again only when
  a fact, a to-do, a task, the topics left out or the day change. The planner's lines also hold a fact a chat turn kept while answering a
  message of the person's (`HomeDesk.latelyForPlanner`), which the prompt's slot does not.
- **What the feed planner knows of the person** (rule 492; `src/feed.ts`, `packages/loop` `feed-plan.ts`, `feed-checks.ts`). Beside the brief,
  the interests, the taste and Lately it reads `<said>`: the person's last 10 main-chat lines of the last 7 days (`saidLines`: a message the sensitive
  floor marks, or that a sensitive note came from, is left out whole, each other sentence is judged alone by Lately's checks; no word of it is logged), so a first edition planned after they spoke is about what they said. The model is told
  to take almost every item from these, and each item says its `scope` (`yours`, `adjacent`, `general`); once the planner knew anything about the
  person, code keeps one `general` item at most and puts it last (unless every item is general). Queries are checked against the people and places named in `<said>` too, and
  against a sentence of five words lifted from it. Each planner run logs `feed.plan` (counts of interest, taste, Lately and chat lines). When
  today's last plan knew a little but made fewer than two items of their own and a turn or the sweep then kept an interest page or a Lately line, `FeedDesk.learned` starts one 3-post update at once; when it knew
  nothing, the app has not yet asked for a first edition until the Feed opens (the app no longer asks as it opens signed in), so a person who chats first is given an edition planned from their words, and one who
  opened the Feed first is given, once they have stopped (45 seconds after the last turn or sweep once something about them is known, at most 4 minutes after the first), their own full edition of 5 posts, which sits above
  the first (once a day, inside the day's five runs and $0.20), logged as `feed.replan`. A post's pictures skip one that is the page's lead image again (the same file under another size, or the same declared
  size) and, when the Images binding makes a 16 pixel thumbnail of each (a transcode's fee, no more than one a picture and only for a post with two or more), one that is another picture's photo again; a source
  that is the same host and path as another is shown once. The planner is called twice at most in a run: the second call only when the first ended cut off (the model thought past its
  allowance) with no plan, and only if nothing of the person's is waiting.
- **The autonomy level and the confirm card** (client protocol, rules 222 to 233; commands spec, rules 72 to 76; `src/autonomy.ts`). The
  person's one level: `conservative`, `proactive` (the default, today's behaviour) or `transcendence` (kept, acted on as `proactive` by the gate, and the
  approval desk then leaves the card out of what commands spec rule 72 lists, in the person's own work).
  - It is one record of `core`, `<store>-autonomy`, payload 1: the level, when it was set, and `rev`, kept exactly as the setting for
    what Sylo keeps is: its own `autonomy` table, the same one change waiting unsent at most, the same outbox keeper that never drops a
    change of it, read back with a lost storage's history (the one last set), and a record that doesn't read as a level read as
    unavailable. A dev user's store keeps the same payload unsealed. Beside the envelope, in the clear, `asks` (1 for conservative, 0
    for proactive, never the level), written with each change and each read with a key, none after a read-back: a routine's occurrence
    is checked before its release, with no session's keys held, and reads that (`actsWithoutKeys`), conservative when it is none.
  - A device sets it with `autonomy_set`, from the version and under the marker it read (the notes' own marker, as `keeping`'s); every
    connection of minor 17 or more is told of each change and reads it in its sync. `autonomy` says the level chosen and the level acted
    at (`acts`). No command sets or reads it: only a device does.
  - It is enforced at the gate: every command line the object runs (a turn's, a reaction turn's, each task's and each routine run's) is
    handed `autonomyGate`, which the command line asks about each action once every check of its own passed and before the handler. The
    level is read there, each time. At `conservative` a `write` action (but `chat react`, `task ask`, `schedule create` and `schedule
    update`) opens a confirm card naming the action and its flags and waits for its answer inside the call, 3 minutes at most: a yes runs
    it, a no is `declined`, no answer `expired`, and nothing runs. A routine's occurrence asks the same before anything is redeemed. A
    level that can't be read, a store that fails and a store without keys at the gate are all acted on as `conservative`.
  - Confirm cards (`ConfirmDesk`) live in memory only, for as long as the call or the occurrence that waits: shown on every connection of
    minor 17 or more and in the sync, presence `needs-you`, a notification as for a card, answered once (a later answer is shown the card
    as it is), withdrawn with a stopped call, run or erased thread. A restart withdraws them with the work, and the call reads
    that it did nothing (`expired`): the run's ledger marks it waiting before the card opens. A confirm card signs nothing and approves no consequential action.
  - The prompt carries one line for a level other than `proactive` (`packages/loop`, `prompt.ts`): advice, never the control.
- **The sticker book on the wire** (client protocol, rules 238 to 249; `src/sticker-wire.ts`, awarding in `src/stickers.ts`, the book in
  `src/sticker-book.ts`). Every connection of minor 19 or more gets `stickers` in its sync, after `autonomy`, and again after each change of
  the book it would read (an award, an op, a book read back; not the days or the zone): what was earned, in the order earned, each with the
  look it was earned in, what this deployment offers (dormant stickers left out) and `introduced`. A device sends `stickers_seen` (marks
  ids seen, ignores ids not earned, sets `introduced`) and `sticker_claim` (only an id on the catalog's claimable list, awarded as every
  sticker is, never twice); both are done once however often sent, so nothing is remembered of them, count against the minute's ops with
  the notes' and the pages', and are answered `sticker_result` on their own connection after the `stickers` that tells every connection.
  A book that can't be read is never sent and refuses both `unavailable`. A `hello` of minor 19 may carry `zone`: one `Intl` knows is
  written into the book once keys can open it, for the person's days; any other is ignored. Logs hold an op's kind, outcome and code, never
  an id or a zone.
- **Browsers under a grant, and the device list** (client protocol, rules 250 to 260; key release spec, rules 53 to 55; `src/companions.ts`).
  - A companion's connection opens in three phases: its `hello` (minor 20 or more) is answered with `welcome`, carrying this activation's key
    and a challenge made for the connection, kept in its attachment, and no sync; then its `companion` frame, the grant and a proof its
    session key signed over that challenge, is checked with the core's `verifyCompanion` against the pinned chain, the clock and the cancel
    records, and the grant's id against the one the edge passed. Unless this activation holds the grant's keys, they are redeemed at the
    key-release Worker with the proof, the release checked, the grant registered at the backend and the release logged in the Unlock Log
    before it is held. Then the connection gets the sync of a client of its minor, without `intent_request` or `devices`, and the login is
    listed. A refusal is `companion_refused` with the code and a close with 1008; a Sylo that keeps nothing sealed refuses `unavailable`.
  - Once open, a companion is a client but for the six frames only a full device sends (`session`, `approve`, `routine_intent`,
    `connect_account`, `disconnect_account`, `autonomy_set`), which the codec refuses `device_required`, and it gets no `intent_request` or
    `devices`. A Sylo whose only keys are a grant's reads, writes and sends its outbox under the grant.
  - The grant's keys stay while a proven connection under it is open and two minutes after the last closes (`GRANT_KEEP_MS`, checked by the
    awake timer); a session's idle tail then drops only what the devices' sessions gave. A grant ends at a recorded cancel naming it (the
    edge's cancel route), at its `exp`, once the pinned head no longer lists the device that signed it, or when the Worker refuses it with
    `cancelled`, `expired` or `unknown_key`: each connection under it gets `companion_end` and a close with 1008, its keys go at once, and a
    reconnect is refused by the proof's check.
  - `devices` goes to each client of minor 20 or more that isn't a companion, in its sync after `stickers` and on each change: the full
    devices the pinned head lists with when each last sent a session, and the logins of the last 30 days with their times and open
    connections, kept in `logins` with the signed grant, ids and times only. When the pin moves to a head that no longer lists a device, each
    connection that sent a session that device signed gets `device_removed` (minor 20 or more) and a close with 1008, the grants it signed end,
    and the keys its sessions gave go. Logs (`companion.*`, `device.removed`) hold codes, counts and reasons, never a grant, proof, challenge
    or id.
- **Erasing a side thread** (client protocol, rules 61 to 65). A device's `erase_thread` is kept in the object's key-value storage until the
  thread's turn and runs, stopped first, and any running turn have ended, and keys are held. Then one transaction takes out the thread's
  messages, wherever they wait, and the runs started there with their mail, and records the erasure under the next seq; the outbox drops each
  put of theirs still waiting and queues a delete for each the backend may hold (backend API spec, rule 38), which the backend logs in the
  person's Unlock Log. The erasure is a record too, queued before those deletes, so a restored history and a device that missed it both hear
  of it. Only the thread's messages and its erasure are the backend's: its runs, their mail, the reactions and the thread's title, pin and
  archive never left this storage, and go with the transaction.
  - **A changeset already made** that carries one of the thread's messages is not sent again as it was. The message's put leaves it, so the
    sealed words leave this storage at once, and its body is made again under the same idempotency key from what it still carries; left with
    nothing, it carries the erasure's own record, so its key is still answered for. The backend applies one body under a key and refuses
    another (`id_reused`, backend API spec, rule 39): when it had taken the first, the outbox takes that changeset's other changes as done,
    and the delete queued behind takes the message back; when it takes the second, it never held the words, and that delete finds nothing
    and ends. `outbox_batches.remade` marks such a changeset. One order stays open: a body made again that the backend refuses claims no
    key, so the body before, if the backend receives it only after that refusal (it takes a request for 60 seconds from when it was
    signed: backend API spec, rule 15), is applied as new, and the delete behind may already have ended on finding nothing. Such a
    message stays at the backend until a storage read back finds it under its erasure and deletes it.
  - **No refusal drops an erasure's change**, since a delete that didn't land would leave the backend the words the person erased, and
    without the erasure's record a storage lost and read back would hold the thread again. While the backend can't write the Unlock Log
    entry (`log_unavailable`), the changeset waits. After a version conflict a delete is made again under the version after the backend's,
    and ends when nothing is left there to delete (the record was never written, or is a deletion already); the erasure's record is sealed
    again from its row (its seq, time and thread id are all it holds) under the version after the backend's. Either is set apart as it is
    made again, alone: named again there, it waits for the next try, so a record that moves at every try holds up nothing else. After any
    other refusal each is made again, the record under the current epoch, and set apart: sent after everything else, so what refused it
    can't take another record's change with it or hold one up. The record goes in a changeset of its own, once a try. The deletes go
    together, a hundred a changeset with nothing else in it (`outbox.together` marks them): each changeset that deletes is an entry in
    the person's Unlock Log, of which a day has a cap, so a thread of a thousand messages refused once costs about a dozen changesets
    and not one a message. A changeset of such deletes that is refused again sends each of its deletes alone from then on, ahead of
    the changesets of deletes still whole, so a refusal that lasts takes one changeset apart and not all; a delete refused again alone
    goes behind the rest. Two refusals are about none of its deletes, `quota_exceeded` (the day's cap of Unlock Log entries: a delete
    never meets the records' quota) and `not_in_intent`: for those the changeset's deletes stay together and wait for the next try. The history lags (client protocol, rule 67) until the backend has taken them all.
- **Reactions** (client protocol, rules 69 to 73 and 121 to 131) are sealed to `conversation` in this object's storage only, one record per
  message and author versioned as it changes (never the outbox, so a restored history has none), and go with their thread's erasure. The
  person's keep the table, record ids and kind they always had (`reactions`, `<store>-r<seq>`, `reaction`); your Sylo's own have theirs
  (`sylo_reactions`, `<store>-y<seq>`, `sylo-reaction`), so an envelope of one never opens as the other's. A row of your Sylo's goes when its
  message's row does (`ON DELETE CASCADE`), so an edge rolled back to code from before that table still erases a thread, and leaves none of
  them behind. Without keys, the object holds the person's latest 200 in memory and asks for a session; a restart drops them, and the client
  sends them again after its next sync. Your Sylo's own are never held: it sets one only in a turn, which runs only with keys.
- **Side threads' titles, pins and archives** (client protocol, rules 89 to 93) are sealed the same way, in this object's storage only (a
  restored history has none): one record per side thread with a random id, whose sealed payload names the thread (a record moved onto another
  row is left out, logged without content). They go in the same transaction as their thread's erasure. Without keys, the object holds the
  changes of up to 500 threads in memory, each thread's merged, and asks for a session; a restart drops them, as it does reactions.
- **History.** When its storage starts empty without a dev reset's fresh start (lost storage), the first session reads back the conversation, its
  erasures and the notes the backend kept (`src/history.ts`), each read logged in the person's Unlock Log by the backend before it is served. The
  history read back is that of the store that wrote last, by its newest message, erasure or note: one that holds notes and no message, as a
  person who only kept notes from a device leaves, comes back too. A message an erasure read back took out never comes back, whether or not
  the backend had deleted it: it is in that erasure's thread with a lower seq, so it is left out and its delete is queued again. An erasure
  that never reached the backend before the storage was lost says nothing: the messages of its thread the backend still holds come back.
  One that is there and can't be read (it doesn't open under the session, or doesn't read as an erasure) names no thread, only, by its
  record id, its seq: so every side-thread message of the store older than it is left out, whichever thread it is in, and none of them
  is deleted at the backend. Nothing erased comes back for an erasure that couldn't be read; kept words of other side threads are hidden
  from this Sylo instead, and stay at the backend. The main thread can't be erased, so its messages always come back, and so does what
  was written in a side thread since. The store keeps those erasures' record ids and seqs (`erasuresUnread`), gives none of those seqs
  again, and a log line counts them and what was left out for them. Nothing reads again later: a storage is read back once.
- **`PlainStore`** (`src/plain-store.ts`) is a dev user's, where dev tokens are taken: plaintext in the object's SQLite, test data only. It opens on
  `local` only, and throws `PlainStoreRefused` anywhere else, so neither staging nor production ever starts a plaintext Sylo.
- **The package** (`src/package.ts`) is an account's whole storage, sealed, for a Sylo moving to a computer and back and for a home's backups:
  every table and the KV storage (but the pinned chain, the object's own count of packages and a dev user's id) as one stream of frames, cut
  into parts of at most 32 MiB of data, each sealed with no secret to `core`'s public key, and a manifest the home device or, for a move in, the
  cloud's activation signs (crypto objects spec, rules 282 and 283). `exportPackage` and `importPackage` on the object are the hooks; where the
  parts are stored and who signs a home's manifest are the caller's. Export reads the storage once, in one synchronous pass, so the package
  is one moment of it, and seals each segment as it is cut into the object's own `package_export` table rather than memory; then it sends
  each part in turn, read back whole, hashed and deleted, and the manifest lists each part's size and hash. An export so holds about one
  part, never the package: a 122.7 MB package of four parts raised the test process's footprint by 57 to 82 MB, where holding every part had
  raised it by 273 to 285 MB. The table goes at each export's end, and what one stopped partway left goes at the next. Import checks the manifest against the object's own chain once, refuses
  a newer storage version, then fetches and opens the parts one at a time, each in pieces of 1 MiB (rule 288), holding what they open to in
  the object's own `package_import` table beside the live storage; only once every part opened does it replace the storage in one
  transaction, and it restarts the object (`restartAfterImport`), so every desk's own setup brings an older layout forward. An import so holds
  about one part and a piece of what it opened, whatever the package's size, and one that stops partway leaves the live storage as it was;
  the next starts the holding table empty, and no package carries it. One import runs at a time (`busy`). **The storage version** (`STORAGE_VERSION`) names the layout of every table: a change to a
  table raises it, saves the new layout in `src/package-fixtures/` beside the old, and gives each new table its row in the fixture
  (`src/package-layout.test.ts` and `tools/src/package-tables.test.ts` fail until it is done).

## Errors

Errors go to our own GlitchTip, content-free, through the Sentry SDK for Workers (`src/errors.ts`); [`docs/ops/glitchtip.md`](../../docs/ops/glitchtip.md)
says how it runs. Reported: an error that escapes the Worker's `fetch` or one of your Sylo's handlers (start-up, `fetch`, alarms, frames,
closes), which is then thrown on as before, and the failures your Sylo carries on from: a failed turn or background run, a command's internal error, an alarm
that couldn't be set.

- **Content-free.** The SDK gets a stand-in for each error: its class name and stack frames, and the same for its causes, never a message
  or a property. The event it builds is copied from an allowlist (`@sylo/diagnostics/error-event`): the event id, level, release,
  environment, the SDK's and runtime's names and versions, the tags `component`, `site` (where it was caught), `action` (a command's
  name) and `error_code` (an error's own code), and each exception's class name, mechanism and frames. No breadcrumbs, request data,
  tracing, sessions or client reports.
- **Only to our GlitchTip.** `GLITCHTIP_DSN` is a Worker secret, set per environment outside the repo; without it nothing is reported, and
  a DSN naming another host is refused. Production takes only `errors.sylo.im`. Staging, and local dev, also take a host Railway generated
  (`*.up.railway.app`), since the Worker can't read Railway's variables; what they send is content-free anyway. The release is the commit,
  which the deploy passes as the `SYLO_RELEASE` var.
- **Nothing in module scope.** Each Durable Object, and each failing request to the Worker, makes its own SDK client on its first error and
  keeps it in a field. The SDK's own wrappers aren't used: they proxy the object's storage, write trace links into it, and record request
  headers, which carry the bearer token.

`POST /dev/error-check`, with a dev sign-in's edge token or a dev token in `Authorization: Bearer` and `{"canary": "<8 to 64 letters, digits and ->"}`,
throws an error in the person's Sylo with the canary in its message, a forged frame, its cause and a property, reports it, and answers
`{"reporting": "on", "eventId": "<32 hex>", "sent": true}` (`"off"` with no DSN bound, `"refused"` with a DSN that isn't ours).
