# A standalone server: your Sylo on a server of your own

- **Status:** the edge's side is built (`SYLO_ENV=standalone` in `apps/edge`: the deployment, its services set, its day ceiling and what its health check requires). The
  backend's side, the image that runs both, and the apps' way of choosing a server are not.
- **Specs:** client protocol, change [`standalone-day-ceiling`](../specs/client-protocol/changes/standalone-day-ceiling.md) (rule 580).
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
tracker, and takes the environment it signs under from its configuration.** So it takes no dev token and no plaintext store, offers no dev route, ghost
chat, guest login or Drive folder, needs its backend's session keys and its backend, and takes a device host only with the host's proof. workerd has no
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
| `backendTransport` | The `BACKEND` service binding when the configuration binds one, else the outbound fetch | The backend sits in the same container on a local port. A binding of its own (a workerd `external` service) reaches it, so the global outbound stays public-only and nothing a model writes can reach the backend. `BACKEND_URL` stays the server's public https origin: the health check takes only https, and a request's signature covers its method and target, not its host. Every backend client the edge builds takes it: the account's, and the Slack gateway's (`backendFetchFor`) |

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
| `BOX_BACKUPS` | absent | No box |
| `COUNTS` | absent | It sends no count to anyone |
| `HOME_LIMIT` | absent | A Cloudflare rate limit; see the known differences |
| `PLACE_LIMIT` | absent | A Cloudflare rate limit; see the known differences |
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
| `OPENROUTER_API_KEY`, `HOME_TOKEN_KEY` | no, but needed | The model key, as in the cloud (without it messages wait); the key of the quick replies' filters and OAuth codes |

workerd binds a variable it was given no value for as null, not as absent. The edge reads null and empty as unset for `STANDALONE_ENVIRONMENT`,
`SPEND_DAY_USD` and the session keys; its other checks rely on the server's start script binding only the variables that are set.

The health check (`GET /health` on the edge's own port) is the only place the configuration is judged as a whole. A Worker with something wrong
keeps serving, and each request fails closed on its own: under an environment it cannot sign under nothing signs or opens and no account's Sylo
starts, and without the session keys no token is taken. Nothing stops the server by itself, so its start must treat a failing health check as fatal,
and the image's test must cover each of its codes here: `session_keys_invalid`, `backend_unconfigured`, `standalone_environment_invalid` and
`key_set_missing`. A passing check may carry warnings in its `sylo-warnings` header (content-free codes, comma-separated; its answer is still `ok`):
today only `spend_day_unreadable`, which the image's start must print so the person sees their ceiling was taken as the default.

### Behind the front door

The edge and the backend share one public name, routed by path, and the paths pass untouched: request proofs sign the target, so neither service may sit
under a prefix the front door strips. The front door sends the edge `/connect`, `/view`, `/home/`, `/oauth/callback`, `/oauth/client.json`, `/v1/favicon`,
`/v1/map/`, `/v1/place`, `/v1/purge/`, `/v1/cancel/` and `/v1/heads/`, and the backend the rest. The one path both have is `/health`, which the front door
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

- **No edge rate limits.** `PLACE_LIMIT` and `HOME_LIMIT` are Cloudflare bindings, and the source they key on is a header Cloudflare sets. `/v1/place`
  and the tunnel route take any number of requests there; the tunnel finds no account with a home and refuses each one.
- **No place on a pairing.** workerd gives no lookup of the requester's address, so a place token says the country `XX` and no region or city, and the
  approving device shows no place.
- **No box.** `sylo browser` and `sylo computer` say no box is reachable, and `sylo about` still describes the cloud's.
- **The Cache API** is not there unless the configuration names one: the site icons and the Slack throttle use it, so the configuration gives a cache
  that keeps nothing.
- **The live Hub is not read:** what the build's seed carries is what can be installed.

## Not in this version

A proof of the server's identity and a key set of its own for key release; the apps choosing a server; the backend's side (its own mode, its allowlist of
who may sign in, the sign-in code where no mail sender is set); the image, its configuration and its start script; connected accounts, calls, pushes and
any provider key but the model's; moving a Sylo to or from a standalone server.
