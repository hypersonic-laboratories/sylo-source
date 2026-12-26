# A standalone server: your Sylo on a server of your own

- **Status:** built: the edge's side (`SYLO_ENV=standalone` in `apps/edge`: the deployment, its services set, its day ceiling, its identity and what its
  health check requires), the backend's (`apps/api`, "A standalone server" in its README) and the image that runs both (`apps/selfhost`), with the proofs
  inside a connection (capability `server_proof`: a proof in every `welcome` and `rekey` of an app pinned to the server).
- **Specs:** client protocol, changes [`standalone-day-ceiling`](../specs/client-protocol/changes/standalone-day-ceiling.md) (rule 580) and
  [`server_proof`](../specs/client-protocol/changes/server_proof.md) (rules 1168 and 1169); backend API, rule 228;
  crypto objects, changes [`server`](../specs/crypto-objects/changes/server.md) and [`server-route`](../specs/crypto-objects/changes/server-route.md) (rules
  363 to 370).
- **Lane:** `sh`, with `loop` (the edge) and `api` (the backend).

## What it is

A standalone server is a whole Sylo that a person runs by themselves: the cloud's edge Worker on workerd (Cloudflare's open-source runtime), the open
backend and Postgres, behind one front door, with no account of ours and nothing of ours required. The people it serves sign in at its own backend, and
their devices pair, seal and approve exactly as they do with the cloud. It differs from [a home](home.md), which keeps one account's Sylo on that person's
computer for an account of ours and leans on our relay and gateway: a standalone server leans on nothing of ours and sends us nothing.

The edge runs as the deployment `standalone`. Beside it one variable, `STANDALONE_ENVIRONMENT`, names the environment it checks and signs everything
under: `production` when it is unset (absent, null, or empty), which is what the apps in the stores sign as; `staging`, for tests with staging's builds of
the apps; anything else fails its health check, and nothing signs or opens. `local` is never taken: the crypto core takes dev devices there.

| Follows the deployment, `standalone` | Follows the signing environment |
|---|---|
| Session and purge tokens' `env` claim: its backend stamps `standalone`, and every other edge refuses those tokens whatever keys it holds | The crypto core: the sealed store, the account's keys, every request the edge signs to the backend, the pairing place token |
| Every predicate of `apps/edge/src/env.ts`, its services set, what its health check requires | The Hub seed the build carries (production's or staging's) |
| What it holds: no key-release key set at all | |

**The key set never follows the signing environment.** `production`'s built-in key set is our key-release Worker's, so a standalone server signing as
`production` must never take it: it has none, binds no `KEYRELEASE` (a bound one fails its health check, `key_set_missing`), and checks no release
receipt (`Services.receipts` is `notHere("standalone")`).

## How it differs from the cloud

The rule, as `env.ts` writes it: **a standalone server answers every predicate as production does, but has no jurisdiction, sends nothing to our error
tracker, takes the environment it signs under from its configuration, and takes no token issued before its start.** So it takes no dev token and no
plaintext store, offers no dev route, ghost chat, guest login or Drive folder, needs its backend's session keys and its backend, and takes a device host
only with the host's proof. Its list of who may sign in changes only when it starts, and its backend ends the sessions of everyone off it before it
serves, so its edge takes no session or purge token issued before that start (`tokensIssuedFrom`, from `SERVER_STARTED`, below). workerd has no
jurisdictions, so its Sylos are created in none (`syloJurisdiction`; every caller that names a jurisdiction asks that one function). A DSN of our tracker
set there is refused (`reportsToUs`, `acceptsGlitchTipHost`), and no event leaves.

As for a home, what differs lives behind one seam: `apps/edge/src/services/standalone.ts` fills every field of `Services`, chosen in `choose.ts`, and
`tools/src/cloud-home-seam.test.ts` fails a direct check of the name `standalone` anywhere outside `env.ts` and `services/`.

| Field | On a standalone server | Why |
|---|---|---|
| `images` | The home's picture engine where the configuration carries it (`LOADER`, `HOME_IMAGE_SANDBOX`, `HOME_IMAGE_WASM`), else `not_configured` | Cloudflare Images is not there; the home's engine runs on workerd with no keys and no network. Never Cloudflare's, whatever is bound |
| `localModel` | `notHere("standalone")` | No keeper on the person's computer |
| `newsPool` | `notHere("standalone")` | The shared pool is refreshed only by the cron, and workerd has none: the Feed writes each edition from its own searches, as production's does |
| `keeperReports` | `notHere("standalone")` | No keeper; errors go nowhere |
| `counts` | `notHere("standalone")` | It sends no count to anyone, whatever is bound |
| `places`, `flights` | `notHere("not_configured")` | No provider anywhere yet |
| `music` | `notHere("standalone")` | A provider whose key is ours |
| `uncensored` | `notHere("standalone")` | Our key under our written contract |
| `keptTotals` | `notHere("standalone")` | What the person keeps lives on the server's disk, which is the only limit, as at a home; no storage is booked past a plan |
| `planSource` | `{ day }`, from `SPEND_DAY_USD` | No plans and no Sparks: one day ceiling per account (below) |
| `hub` | `notHere("standalone")` | The live Hub's host is ours, and a standalone server reaches no service of ours: the build's seed is its catalogue, checked by the same pins |
| `customRuns` | `notHere("standalone")` for both kinds | A remote server would be reached from the server's own outbound; nothing is offered until that is designed |
| `ownBrowser`, `ownComputer` | `notHere("standalone")` | The box is a container of our cloud |
| `computers` | The person's hosts, as production | A host takes its proof; no desktop app links to a standalone server yet, so none is offered in practice |
| `receipts` | `notHere("standalone")` | No key-release key set (above) |
| `serverIdentity` | Its identity key and what its proofs state, from the configuration (below); `not_configured` when any part is missing or out of form, and then no crypto instance is made | The cloud answers `notHere("cloud")` and a home `notHere("home")`: Sylo's own deployments have no server key, and their instances are made with no server |
| `backendTransport` | The `BACKEND` service binding when the configuration binds one, else the outbound fetch | The backend sits in the same container on a local port. A binding of its own (a workerd `external` service) reaches it, so the global outbound stays public-only and nothing a model writes can reach the backend. `BACKEND_URL` stays the server's public https origin: the health check takes only https, and a request's signature covers its method and target, not its host. Every backend client the edge builds takes it: the account's, and the Slack gateway's (`backendFetchFor`) |
| `sourceLimits` | The edge process's one count (`apps/edge/src/services/address-limits.ts`): 30 requests a minute from one source on `/v1/place` and on the tunnel's route, 120 on the proof's route, each apart, then a 429 | No Cloudflare binding counts them there. The source is `CF-Connecting-IP`, which the front door overwrites with the connection's address on every request it sends the edge; an IPv6 address counts by its /64. The cloud answers `notHere("cloud")`, its bindings counting as before, and a home `notHere("home")`, as it serves none of them; the proof's route, which the cloud does not have, takes a number of its own (`PROOF_REQUESTS`) |

### Its identity

A standalone server has an identity key, an Ed25519 key its image makes at the first start with the crypto core (crypto objects spec, rule 368) and keeps on
its volume. It is the identity of every account on the server: an app pinned it when the person set the server up, after comparing its fingerprint with
the one the image prints at every start, and every account made there names its key id in its chain (`!server`, rule 367).

- **The edge holds the key** (`SERVER_KEY`, the seed in base64url) and nothing else does. It reads it into a crypto instance made for one proof at a
  time, never into module scope: the key is the server's, not a person's, and every account's object of the isolate could read the same variable anyway.
- **Every crypto instance the edge and the backend make names the server** (`SERVER_KEY_ID`, public): each account's keys, its service signer, the
  object's other instances, the place token's signer (`instanceOptions`, `apps/edge/src/services/services.ts`), and the backend's one core
  (`coreOptions`, `apps/api/src/core-wasm.ts`). So the server opens only accounts made for it: a chain of another server, or of Sylo's own with no
  server, is `wrong_server`. On every other deployment the options are what they were. Where the identity is missing, the edge makes no instance at all.
- **The route `POST /.well-known/sylo-server`** (rule 370) answers a device's nonce with a fresh proof, made by the core with the key: the server's one
  origin (`SERVER_ORIGIN`), the edge's connection and the backend on it, its release (`SYLO_RELEASE`), the backend API's version and how a sign-in code
  arrives (`SIGN_IN_CODE`, `printed` or `email`, which the image derives from the same setting that gives the backend a mail sender, so the two never
  disagree). It is asked before any credential exists, so it bounds a request before reading it (256 bytes), takes one canonical nonce and nothing
  else, reflects nothing but the nonce inside the signed proof, makes one signature per request, keeps nothing of a request but its source's count and
  logs the status alone. A source past its limit (`sourceLimits`, above) is refused before the core is asked, with a 429 whose `Retry-After` is the
  seconds left of the minute: only a request holding one nonce as the rule asks is counted, so a refusal for a request's form is the same whatever the
  count. Only a place with an identity has the route; every other deployment answers the path as an unknown one. Its proof says `proves`: the server
  proves its connections.
- **It proves each connection of an app pinned to it** (client protocol, capability `server_proof`, rules 1168 and 1169). A `hello` that names the
  capability carries the nonce the app's core drew for the connection; the object keeps it in the socket's attachment, so it outlives hibernation, and sends
  a proof with `use` `"connection"` in the `welcome` and in every `rekey`, for that nonce, the frame's activation and the account, made with the key in an
  instance dropped before the frame goes (`#serverProofsFor` in `apps/edge/src/sylo.ts`). The app's core checks it before the app signs a session for that
  activation, so the scope keys go only to an activation the key vouched for. A place with no identity settles no `server_proof` and sends no proof.

### The day ceiling

A standalone server sells no plans, so the account's spend ceiling there is one day ceiling over each account's paid work in a UTC day, set by
`SPEND_DAY_USD` (`apps/edge/src/services/spend-day.ts`) and enforced where every paid call already asks (`account-spend.ts`):

| `SPEND_DAY_USD` | Each account's day |
|---|---|
| unset (absent, null, or empty) | 20 dollars and 20,000 calls |
| a positive number of dollars, plain decimals (`5`, `7.5`) | That many dollars, and a thousand calls to the dollar |
| `off`, exactly, in lower case | No ceiling: the person's own key pays for whatever their Sylo does |
| anything else | 20 dollars and 20,000 calls, as unset, and a warning: the health check passes with `spend_day_unreadable` in its `sylo-warnings` header, and the Worker logs `spend.day_unreadable` as each account's Sylo starts. Never no ceiling, and never another ceiling than the default |

The week of Sparks never runs out there (`limit` is the largest whole number), so the day is the one limit; the meter says the plan `max`. No plan is read
from the backend, and `ADMIN_ACCOUNTS` moves nothing. Metering, the categories and the bookings are the cloud's.

### Cloudflare's resources

| Resource | On a standalone server | Why |
|---|---|---|
| `SYLO` | same | The person's own object, in workerd's local disk storage |
| `LOADER` | same | workerd's own Worker loader (it needs `--experimental`), for Hub apps and the picture engine |
| `AI` | absent | Pictures go through the model key's provider; Workers AI is used only when `IMAGE_MODEL_ID` names its model |
| `KEYRELEASE` | refused | No key set to check its receipts against (`key_set_missing`) |
| `IMAGES` | replaced | The home's picture engine, from the configuration |
| `NEWS_POOL` | absent | Refreshed only by the cron; see above |
| `PHONE_CALL` | absent | Calls are not offered; the phone routes answer 404 without their secrets |
| `CHAT` | absent | Chats between two people are closed here in code, as on production (the chats spec, rule 4) |
| `BOX_BACKUPS` | absent | No box |
| `COUNTS` | absent | It sends no count to anyone |
| `HOME_LIMIT` | replaced | The edge counts the tunnel's route itself, in memory (`sourceLimits`, above) |
| `PLACE_LIMIT` | replaced | The edge counts `/v1/place` itself, in memory (`sourceLimits`, above) |
| `containers` | absent | No box |
| `triggers.crons` | absent | workerd runs no cron |

### What its configuration sets

| Variable | Required | What it is |
|---|---|---|
| `SYLO_ENV` | yes | `standalone` |
| `SESSION_TOKEN_KEYS` | yes | Its backend's public keys for session tokens (`session_keys_invalid` otherwise) |
| `BACKEND_URL` | yes | The server's public https origin (`backend_unconfigured` otherwise) |
| `EDGE_SERVICE_KEY` | yes | The edge's service key, which signs every request to the backend (`backend_unconfigured` otherwise) |
| `BACKEND` | no | The binding to the backend in the same container (above) |
| `STANDALONE_ENVIRONMENT` | no | `staging` for tests; unset, `production` |
| `SPEND_DAY_USD` | no | The day ceiling (above) |
| `SERVER_KEY` | yes | The server's identity key, base64url of its 32-byte seed, which the image makes at the first start (`server_key_invalid` otherwise) |
| `SERVER_KEY_ID` | yes | Its key id, base64url of 32 bytes, public: the backend is given the same value (`server_key_invalid` otherwise, and `server_key_mismatch` for a key of another id) |
| `SERVER_ORIGIN` | yes | The server's one public origin, as the crypto core's normalisation writes one: `https://`, a lowercase host (a serialized IPv6 address in brackets), a port other than 443 |
| `SIGN_IN_CODE` | yes | `printed` where the backend has no mail sender, `email` where it has one |
| `SYLO_RELEASE` | yes | The image's release, 1 to 64 characters (`server_proof_unconfigured` for any of these three out of form) |
| `SERVER_STARTED` | yes | When the container started, in milliseconds since the epoch, which the image's start reads before its backend runs: the edge takes no session or purge token issued before it, as the list of who may sign in changes only at a start (`server_start_invalid` for anything but a whole number) |
| `OPENROUTER_API_KEY`, `HOME_TOKEN_KEY` | no, but needed | The model key, as in the cloud (without it messages wait); the key of the quick replies' filters and OAuth codes |

workerd binds a variable it was given no value for as null, not as absent. The edge reads null and empty as unset for `STANDALONE_ENVIRONMENT`,
`SPEND_DAY_USD` and the session keys; its other checks rely on the server's start script binding only the variables that are set.

The health check (`GET /health` on the edge's own port) is the only place the configuration is judged as a whole. A Worker with something wrong
keeps serving, and each request fails closed on its own: under an environment it cannot sign under nothing signs or opens and no account's Sylo
starts, and without the session keys no token is taken. Nothing stops the server by itself, so its start must treat a failing health check as fatal,
and the image's test must cover each of its codes here: `session_keys_invalid`, `backend_unconfigured`, `standalone_environment_invalid`,
`server_key_invalid` (the identity key or its id missing or unreadable), `server_key_mismatch` (a key whose id isn't `SERVER_KEY_ID`, the one the
backend's core is made for), `server_proof_unconfigured` (the origin, the sign-in code or the release out of the form a proof takes),
`server_start_invalid` (the start missing or not a whole number of milliseconds) and `key_set_missing`. A passing check may carry warnings in its `sylo-warnings` header (content-free codes, comma-separated; its answer is still `ok`):
today only `spend_day_unreadable`, which the image's start must print so the person sees their ceiling was taken as the default.

### Behind the front door

The edge and the backend share one public name, routed by path, and the paths pass untouched: request proofs sign the target, so neither service may sit
under a prefix the front door strips. The front door sends the edge `/connect`, `/view`, `/home/`, `/oauth/callback`, `/oauth/client.json`,
`/v1/map/`, `/v1/place`, `/v1/purge/`, `/v1/cancel/`, `/v1/heads/` and exactly `/.well-known/sylo-server`, and the backend the rest. The edge's site
icons (`/v1/favicon`) are among the rest, so the backend answers them 404: only the web build asks them, and the one web build that can be pinned to a
server of a person's own, the desktop app's window, takes pictures from Sylo's own edges alone (`img-src` in `apps/desktop/src-tauri/tauri.conf.json`), so
its asks never leave it; and each ask would make the server fetch from its own address, with nothing cached. They return, with a limit per source, when
that window takes pictures from the server it is pinned to. The window's own health check is the proof's route: its page is another origin, and a
browser refuses it any read of `/health`, which is the backend's and same-origin (`Cross-Origin-Resource-Policy`), while the edge answers a GET of
`/.well-known/sylo-server` with a 404 any page may read, makes no proof for it and counts none against the source's limit; until the edge itself
answers, the window takes its server for away (`apps/app/src/core/chat/health.ts`). Caddy answers an ACME
challenge under `/.well-known/acme-challenge/` itself while an order waits for one; no route here matches that path. The one path both have is `/health`, which the front door
gives to the backend; the edge's own health check is asked on its own port.

The edge also has `/debug/traces/`, `/phone/`, `/slack/` and `/dev/`, and the server's front door (`apps/selfhost/src/caddyfile.ts`) sends none of them
to it, so the backend answers each with its 404. They are left out on purpose, not forgotten: the trace and developer routes are for our own
deployments (and the edge refuses its developer routes on a standalone server whatever reaches it), and a standalone server has no Slack app and no phone
line of the person's own to send their webhooks. A change that gives a standalone server one of them routes its path here and says why.

### What it does not run

workerd has no cron, so the Worker's `scheduled` handler never runs on a standalone server. Each thing it does has its answer:

- **The news pool's refresh** (`refreshPool`): no pool is used (`newsPool` above), so there is nothing to refresh.
- **The model-credit probe** (`probeModelCredit`): it tells our tracker when our model account runs low, and a standalone server tells our tracker
  nothing. A person's own key that runs dry is said in the turn it fails.

Everything else a Sylo does on its own runs from its object's alarm, which workerd fires, also when it fell due while the server was down.

### Known differences

- **The edge's own rate limits.** `PLACE_LIMIT` and `HOME_LIMIT` are Cloudflare bindings, so on a standalone server the edge counts `/v1/place` and
  the tunnel's route itself (`sourceLimits`): the bindings' 30 requests a minute from one source, each route apart, in fixed windows that begin on the
  minute, refused as the cloud refuses (429, `Retry-After: 60`). The source is the header the front door writes, `CF-Connecting-IP`, as Cloudflare
  writes it in the cloud; an IPv6 address counts by its /64, as the backend's limits count one. The counts live in the edge process's memory alone, an
  address or a /64 and a number for each source for one minute, never written or logged; a route holds at most 10,000 sources a minute, dropping the
  one counted first when a new one comes, and a restart starts every count afresh. Where every client arrives as one address (Docker Desktop, rootless
  Docker), they share one allowance. The proof's route, which only a standalone server has, is counted the same way, apart from the other two, under a
  number of its own (`PROOF_REQUESTS`), 120 asks a minute from one source: each proof costs a crypto instance's start and one signature, and an ask
  past the limit makes none. As the windows begin on the minute, a source can make up to 240 in a few seconds across a window's edge. Its 429's
  `Retry-After` is the whole seconds left until the minute ends, where the other two say the cloud's 60. The site icons' route is not routed to the
  edge at all ("Behind the front door", above).
- **No place on a pairing.** workerd gives no lookup of the requester's address, so a place token says the country `XX` and no region or city, and the
  approving device shows no place.
- **No box.** `sylo browser` and `sylo computer` say no box is reachable, and `sylo about` still describes the cloud's.
- **The Cache API** is not there unless the configuration names one: the site icons and the Slack throttle use it, so the configuration gives a cache
  that keeps nothing.
- **The live Hub is not read:** what the build's seed carries is what can be installed.

## Not in this version

A key set of its own for key release; the apps choosing a server; the site icons, with a limit per source; connected accounts,
calls, pushes and any provider key but the model's; moving a Sylo to or from a standalone server, or to another identity key.
