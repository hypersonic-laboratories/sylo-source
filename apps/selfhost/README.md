# apps/selfhost

A Sylo server of a person's own, in one Docker image: the cloud's edge (`apps/edge`) on raw [workerd](https://github.com/cloudflare/workerd),
the backend's open edition (`apps/api`), PostgreSQL and a front door ([Caddy](https://caddyserver.com)) that gets and renews the server's
certificate. Nothing of ours is needed to run it, and it sends us nothing: no key release, no browser box, no phone line, no counts, no error
tracker. This page is for a person running a server of their own, and for a maintainer of the image.

**The edge and the backend run as the `standalone` deployment** (`src/deployment.ts`), and the image runs no other: the edge reaches the backend
through a `BACKEND` service binding at the server's own https origin, with its outbound network public-only; the backend prints its sign-in codes
where no mail sender is set. The model trials run an image of their own with `src/trial-deployment.ts` in that file's place ("Try it", below); the
image's build leaves that file out, and a test reads the Dockerfile to check that no file the image carries names another deployment.

## Build

From the repository's root (this repository or the public copy `pnpm oss --to <folder>` writes; both build the same image):

```sh
docker build -f apps/selfhost/Dockerfile -t sylo-server --build-arg SYLO_RELEASE="$(git rev-parse --short=12 HEAD)" .
```

`SYLO_RELEASE` is the image's release, 1 to 64 letters, digits and `. _ + -`: a version or the commit. The server's proofs name it, so an app shows it
and can tell a server that needs updating; the banner prints it, and the backend's start line names it (`release`, from `dist/RELEASE`, as the
backend's own image writes it). Unset, the image says it is `unreleased`.

The build compiles the crypto core's release module as the backend's image does (its crate gates included), the backend's open edition
(`apps/api/src/commercial` is removed first, as the public copy has none), and the edge's bundle with wrangler's dry run (`src/build.ts`).
workerd comes from the npm package `pnpm-lock.yaml` pins, checked against the lockfile's integrity line (`src/workerd-pin.ts`), so the image's
workerd and its bundle are a pair. Production's model and loop settings are read from `apps/edge/wrangler.jsonc` at build time
(`src/edge-settings.ts`): a production var that file neither carries nor leaves out stops the build, and a unit test runs the same check over that
file, so the lane that adds the var sees it in `checks`. The home's picture engine (`apps/home`'s `buildImageSandbox`, ImageMagick in WebAssembly) goes
beside the bundle, bound as `HOME_IMAGE_SANDBOX` and `HOME_IMAGE_WASM`.

`check-image.sh <tag> <release> [<prefix>]` builds the image from the tree it runs in and then runs every trial below that needs no secret; it stores nothing. The
public repository's `image` workflow runs it on GitHub's hosted runners for a version tag `v<release>` (the release a digit first), once on an amd64 runner and
once on an arm64 one, and only when both passed stores the two in GitHub's registry as one image from the next version tag on (`ghcr.io/<owner>/sylo-server`,
under its version, and as `latest` when it is the newest version stored), and by hand as a dry run of both;
the private repository's test build runs it on a written public copy at night, when `main` changed what the image is built from. Neither needs a secret, and the public workflow's own file (`.github/workflows/image.yml` there, written from
`tools/src/oss/public/image.yml`) says what it runs and which of its jobs may write to the registry.

## Run

`-e OPENROUTER_API_KEY` passes the variable from the shell that runs `docker run`, so set it there first; `read -rs` keeps the key out of the
shell's history:

```sh
read -rs OPENROUTER_API_KEY && export OPENROUTER_API_KEY
docker run -d --name sylo --restart unless-stopped -p 80:80 -p 443:443 -v sylo-data:/data \
  -e SYLO_ADDRESS=203.0.113.7 -e OPENROUTER_API_KEY -e SYLO_ALLOWED_EMAILS=person@example.com sylo-server
```

At every start, once every process is up, the server prints a banner beginning with its address, its **fingerprint** and its release. The fingerprint
is twenty symbols in four groups of five (`K7MPQ-9WX4J-3HDRT-ZB8EN`). The fingerprint is the server's identity key's, which the app shows when the
person points it at this server: they compare the two before the app trusts it. It is not a secret, and it stays the same across restarts, upgrades
and a new address, for as long as the volume keeps the key.

Before the server holds anything you would miss, read "Before you rely on it", below.

A server needs a public address, with ports 80 and 443 reachable from the internet: the start refuses an address the internet can't reach
(private, shared, loopback, link-local), as Let's Encrypt issues no certificate for one. A machine reachable only on a home network is not
served by this version.

The image is built for amd64 (Intel and AMD) machines, and not yet for arm64.

| Variable | Required | What it is |
|---|---|---|
| `SYLO_ADDRESS` | yes | The server's public IP address (either family), or a name pointed at it; alone, with no scheme, port or path |
| `OPENROUTER_API_KEY` | yes | The person's OpenRouter key, which every model call is made with |
| `SYLO_ALLOWED_EMAILS` | yes | The addresses that may sign in, comma-separated, at most 64 |
| `SYLO_DAY_LIMIT_USD` | no | Each account's day of paid work in dollars (plain decimals, `5` or `12.50`), 20 unless set; the exact word `off` for no ceiling. It counts paid calls too, 1,000 per dollar (10 at `0.01`), and the day ends at whichever runs out first. The edge reads it: one it can't read runs at 20, and the start prints a warning saying so |
| `SYLO_MODEL` | no | The model for turns (the edge's `MODEL_ID`), an OpenRouter model's id such as `vendor/model-name`; unset, the image's |
| `SYLO_BACKGROUND_MODEL` | no | The model for the background work nobody waits on (`BACKGROUND_MODEL_ID`); unset, the image's, whatever `SYLO_MODEL` says |
| `DATABASE_URL` | no | The person's own Postgres; set, the one inside doesn't start, and a start that would make the server's key asks it first ("Inside", below) |
| `DATABASE_TLS` | with `DATABASE_URL` | `verify` (the default) or `off` |
| `CLOUDFLARE_EMAIL_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `EMAIL_FROM` | no, all or none | A mail sender for sign-in codes |

A start that finds one missing or malformed says so for each and exits 2, never echoing a value. Every other `SYLO_` name is refused, so a
typo can't pass for a setting. `src/variables.ts` maps these, and nothing else, to the edge's and the backend's variables: none of ours that a
server must not send to (`GLITCHTIP_DSN`, `KEYRELEASE_KEY_SET`, the counts' and billing's, the phone line's) is ever set, and the backend's
standalone mode refuses them besides. The edge binds no `KEYRELEASE`, `COUNTS`, `NEWS_POOL`, `PHONE_CALL`, `CHAT` or
`IMAGES`.

The models: every call goes to OpenRouter with the person's key, at the address the image carries, which is not a setting in this version; the
two models above are the only ones a person names, and the embedding, transcription, picture and search models stay the image's, as do the
fallbacks behind a failed call. A named model is checked as an id's shape alone (no spaces or control characters, within the edge's own length),
never against a list. Every call still asks for zero data retention and no data collection, checked before it leaves, so a model that no such
endpoint serves fails on its call with the provider's error, rather than being refused at start. The prompts are tuned for the image's models:
another model's behaviour is the person's choice. The start's banner names both models and whose each is.

Once it serves, the supervisor reads the edge's content-free line for each model call (`model.call`) as it passes it on, and says on a line of its
own starting `Warning:` what points at a setting: OpenRouter refusing the key in `OPENROUTER_API_KEY` (401); refusing payment on that key (402,
which the edge marks `credit_refused`: the account's credit run out, the key's own credit limit used up, or too little credit left for a call);
refusing the calls to the model named in `SYLO_MODEL` or `SYLO_BACKGROUND_MODEL` while it has answered none since the start (400, which OpenRouter
gives for an id it doesn't know among other bad requests, so the line says that much and no more; or 404, no such model or no endpoint of it that
takes calls with zero data retention); or the image's fallback answering three background calls that asked `SYLO_BACKGROUND_MODEL` first, with none
answered by that model. A model the person didn't name, a call made with a key given in the app, and any other status (a rate limit, a provider
down) say nothing here. Each is said the first time it holds, then at most once an hour while it does (by a clock that setting the time back can't
stop), with its count since the start; a restart, which a changed setting needs, says it again. The line holds the setting's name, the model's
id, the status and counts, and never the key, a message's words or an address (`src/model-words.ts`): `docker logs sylo 2>&1 | grep Warning:`.

Ports 80 and 443 only: Caddy answers the ACME challenges and serves https on them. The backend (8080) and workerd (8787) listen on loopback,
Postgres on a unix socket alone, and Caddy's admin is off.

The certificate names `SYLO_ADDRESS` alone. On `--network host` the server also answers at the machine's IPv6 address, but with the IPv4
address's certificate, which a client checking it refuses; a certificate for an IPv6 address needs that address as `SYLO_ADDRESS`. Behind Docker's
port proxy an IPv6 client goes through Docker's userland proxy, and so most likely arrives as the proxy's address: not tested. Caddy registers its
ACME account with no contact address, so Let's Encrypt sends no expiry warnings: the health check covers expiry ("Inside", below).

The backend's limits on sign-in codes and joiners count each requester by the address the front door writes in `X-Real-IP` (its start line says
`source: header`), which is the connection's own. Docker keeps a client's address on a published port when the daemon is rootful on Linux and
its NAT rules carry the port (`sudo iptables -t nat -S DOCKER` lists a DNAT rule for 443). Docker Desktop, rootless Docker and a daemon with
`iptables` off pass every connection through a proxy instead, so every client arrives as one address (the bridge's gateway) and shares one
allowance: there, run with `--network host` on Linux, or on a rootful daemon. `docker info` names Docker Desktop in its `Operating System` line and
rootless in its `Security Options`. On Debian 13's own `docker.io` (26.1.5, rootful), both behind the port proxy and with `--network host`, the
server's sockets saw a client on the internet at its own address, and forged address headers bought it no second allowance.

`docker stop` gives the server Docker's default ten seconds, and the supervisor's stop fits inside them (below). With a shorter timeout, or under
Compose's `stop_grace_period` set lower, Postgres may be killed before its checkpoint and recovers from its log at the next start.

**Capabilities.** Docker's default set is more than the image needs. This set starts and stops it; it was found by taking each capability away once,
by hand:

```sh
docker run -d --name sylo --restart unless-stopped -p 80:80 -p 443:443 -v sylo-data:/data \
  --cap-drop=ALL --cap-add=CHOWN --cap-add=DAC_OVERRIDE --cap-add=FOWNER --cap-add=SETUID --cap-add=SETGID --cap-add=KILL --cap-add=NET_BIND_SERVICE \
  -e SYLO_ADDRESS=203.0.113.7 -e OPENROUTER_API_KEY -e SYLO_ALLOWED_EMAILS=person@example.com sylo-server
```

The supervisor runs as root to give the volume's files their owners and modes (CHOWN and FOWNER, and DAC_OVERRIDE to reach folders that are their
users' alone) and to start each process as its own user (SETUID, SETGID); without any of these the start stops (EPERM, or EACCES without
DAC_OVERRIDE). Without KILL it serves, but at `docker stop` it can't signal its processes, so Docker kills the container after its ten seconds, Postgres
with it, which recovers from its log at the next start. Caddy carries `cap_net_bind_service` as a file capability, which the kernel won't run without
NET_BIND_SERVICE in the container's set. `--security-opt no-new-privileges` works beside them on Docker's own network, where any user may bind a port
under 1024; where only the capability may (as on `--network host`), it stops the front door binding 443. That last case was tried on Docker's network
with the host's setting (`--sysctl net.ipv4.ip_unprivileged_port_start=1024`), not on a host's network itself. The `caps` trial shows the set is
enough and that none at all fails, not that each one is needed.

On a machine with 2 GB of memory, the image idled at 638 MiB (`docker stats`, no account awake).

Running it:

- **The sign-in code.** With no mail sender, each code is printed in the container's output beside the address it is for:
  `docker logs sylo 2>&1 | grep "sign-in code"`. Its codes, printed or emailed, are 8 letters in two groups of four, such as `BCDF-GHJK`, and
  never hold a digit: the app on your server sends it nothing with a digit in it, as a code of digits is one Sylo's own service sent.
- **A code nobody asked for** (a line in the output, or an email, for an address on your list, when no one with that address was signing in)
  means someone else asked for it: to find out whether that address is on your list, or to use up its codes so it can't get one. They can't read
  the code, which only the output or that address's mailbox holds. The server answers an address that isn't on the list exactly as one that is,
  refusals included, so a few asks tell them nothing; an ask for an address not on the list prints no code, only a line holding
  `"event":"auth.unlisted"`, which names no address. An address gets at most 5 codes in a clock hour, 10 in a day (UTC) and 10 in any 24 hours,
  and each source address may ask 4 times an hour and 8 a day, whichever addresses it asks for.

  Only signing in on a new device needs a code: the first time, or again after signing out or leaving the server. A device that is already
  signed in keeps its session without a code, whatever anyone asks. To get back in while an address's codes are used up:

  - Add the new device from one that is still signed in ("Add a device"): one of the two shows a code, you type it on the other, and the
    signed-in one approves. No email code is needed.
  - Wait: the hour's 5 start afresh at the next clock hour; after 10, the next comes once the oldest of them is a day old.
  - Restart the server (`docker restart sylo`): it forgets the counts it keeps in memory, each address's hour and day and each source's, so an
    address that hasn't had 10 codes in the last 24 hours gets one again at once. The database's count of 10 in any 24 hours stays.

  Where every client arrives as one address (Docker Desktop, rootless Docker or a daemon with `iptables` off, above), everyone shares one source's
  4 asks an hour and 8 a day: 4 asks from anywhere, for any address, on the list or not, keep everyone from getting a code until the hour ends.
  Run it on a rootful daemon, or with `--network host` on Linux.
- **After a power loss or a hard reset,** Docker's log file can end in a torn line, and plain `docker logs` then stops there
  (`error from daemon in stream: Error grabbing logs`), showing nothing newer. `docker logs --tail 200 sylo` still reads the newest lines.
- **A start that refuses** (exit 2: a setting missing or malformed, a key file lost or emptied) is started again by `--restart unless-stopped`, over
  and over, each time saying the same. Hold it while fixing the cause with `docker update --restart no sylo`, and give it back with
  `docker update --restart unless-stopped sylo` once it starts.
- **Letting another person in** means making the container again with the new list, on the same volume, which keeps the key, the accounts and the
  certificate:

  ```sh
  docker stop sylo && docker rm sylo
  docker run -d --name sylo --restart unless-stopped -p 80:80 -p 443:443 -v sylo-data:/data \
    -e SYLO_ADDRESS=203.0.113.7 -e OPENROUTER_API_KEY -e SYLO_ALLOWED_EMAILS=person@example.com,friend@example.com sylo-server
  ```

Known limits of this version:

- No request rate limit at the front door (Caddy's standard build has none); the edge limits three of its routes itself. `/v1/place` and the
  tunnel's route (`/home/`) are limited in the cloud by Cloudflare bindings, absent on workerd, so on a server the edge counts them in its own
  memory, as many as the cloud's bindings take: 30 requests a minute from one source on each, then 429 with `Retry-After: 60`, the cloud's answer.
  The source is the address the front door writes into `CF-Connecting-IP` on every request it sends the edge, the connection's own, so a forged
  header buys no new allowance, and an IPv6 client counts by its /64. A route counts at most 10,000 sources a minute, and a restart starts every
  count afresh. As with the backend's limits (above), behind Docker Desktop, rootless Docker or a daemon with `iptables` off every client arrives
  as one address and shares one allowance. The `limits` trial (`src/trials.ts`) asks each route 31 times from one address at the start of a
  minute, each forging another address in every header, and expects the 31st refused and the container's own address answered at once after.
  The third is the proof's route (`/.well-known/sylo-server`), which anyone may ask, as an app must before it signs in, each ask costing one crypto
  instance's start and one signature: it is counted the same way, apart from the other two, under a number of its own, 120 asks a minute from one
  source, then answered 429 with no signature made and a `Retry-After` of the seconds left of the minute; the `limits` trial does not ask it. The edge's
  site icons (`/v1/favicon`) are not routed to it here, and the backend answers them 404: only the web build asks them, and the desktop app's
  window, the one web build that can be pinned to a server, takes pictures from Sylo's own edges alone, while each ask would make the server fetch
  from its own address.
- No Slack and no phone line. The front door sends the edge's Slack and phone webhooks (`/slack/`, `/phone/`) and its developer-only paths
  (`/dev/`, `/debug/traces/`) to the backend, which answers 404; the edge refuses its developer-only paths on a standalone server anyway.
- No server reachable only on a home network (above).

## Before you rely on it

What to know before a server holds anything you would miss. Each point says what this version's code does.

- **The container's output can sign people in.** With no mail sender set, the backend prints every sign-in code there beside its address, and a code
  works once, for 10 minutes. So whoever can read that output (`docker logs`, Docker's log file on the host, anything the log is shipped to) and
  reach the server can sign in as any address on the list: they ask for a code for it, as the app does, and read it there. Guard the output as you
  guard the volume's keys, or set the three mail settings ("Run", above): codes are then emailed, and none is printed. None of the image's trials
  sends a code by mail. A listed address whose person has not signed in yet can be signed in by whoever reads the output first, and the account is
  then made for that reader's device.
- **Who can read what on the machine.** A server holds on one machine what our cloud keeps in two places: the sealed data, and each account's keys
  and messages in memory while its Sylo is awake. So whoever controls the machine (you, its provider, anyone who is root or may run Docker on it)
  can read what the people on it share with their Sylo while it works, and the people you let in trust you with that. The volume's keys are in the
  clear ("Inside", below), and the model key is in the container's settings, where `docker inspect sylo` shows it.
- **Taking an address off the list** is the same step as letting one in ("Run", above), with a shorter list. The list is read when the container
  starts, so it changes only when the container is made again, and that restart closes every open connection, everyone's. Before the restarted
  backend answers anything, it ends every session of each address the list no longer holds, and its output says how many in one line
  (`"event":"auth.unlisted_ended"`, a count and no address); and the edge takes no token issued before the restart. So from the restart that
  person's devices are refused at once, by the backend and at every connection, and adding a device ("Add a device") does not get around it: a
  device approved before the restart gets no session when it finishes joining. Nothing but a restart ends that person's sessions. Nothing of their
  account is deleted. Putting the address back is another restart, and brings none of their sessions back: each of their devices signs in again,
  with a new code. Everyone else signs nothing in again: after every restart, an update or a crash among them, a phone or a desktop app still
  holding a token from before it is refused once as it connects again, and the app gets a new token from its session and connects by itself,
  within seconds of the server's return.
- **What this version does not do:**
  - No notification reaches a phone: the image gives the backend no push settings, so nothing is sent through Apple's or Google's push services.
    A reminder that falls due while no session's keys are held stays owed, and is written in the chat only once they are; no notification is sent
    for a reminder either way.
  - No connected accounts, such as Gmail or Google Calendar: the image sets none of the settings a connection needs, so none is offered.
  - No routine runs at its scheduled time. Your Sylo opens your data only under a session one of your devices started. In our cloud a separate
    service, key release, hands a routine its keys when it comes due; a server has none, so each scheduled run is left out and the routine records
    why. A longer task gets no key of its own either, so it works only while a session's keys are held.
  - Your Sylo has no browser of its own, makes no phone calls and has no Slack ("Known limits of this version", above).
  - No web app in a browser and no Chrome extension connects to it: the phone app and the desktop app do ("Connecting the app", below).
  - No account moves between our cloud and a server, in either direction: an account is made for one server's key, and no other server opens it
    ("Inside", below).
  - The Hub is the catalogue the image was built with; the live one is not read.
  - No error report leaves the server: what goes wrong is in the container's output, and nobody else is told.
  - One model provider for the server's key: OpenRouter. No other provider or address can be set ("Run", above).
  - It needs a public address with ports 80 and 443 reachable from the internet, on an amd64 machine ("Run", above), and a clock that is right: the
    backend takes a device's signed request only within 60 seconds of its own time.
- **What anyone on the internet can reach.** Ports 80 and 443 answer whoever finds the address, and the front door limits no one's requests. What
  counts requests per source is the backend, for asks for a sign-in code and for a joining device's requests, and the edge, for three of its
  routes: `/v1/place` and `/home/` ("Run" and "Known limits of this version", above, give the numbers), and `/.well-known/sylo-server`, at 120 asks
  a minute from one source. The edge counts none of its other routes. That last one, which an app checks the server on, takes no credential: it
  tells anyone who asks that a Sylo server is there, with its key, its release and whether its codes are printed or emailed, and makes one
  signature for each ask; past a source's 120 in a minute it answers "too many requests" (429) with the seconds to wait, and makes no signature.
  Where every client reaches the server as one address (Docker Desktop, rootless Docker, a daemon with `iptables` off, or a proxy in front of
  the server), every phone shares that one allowance: a stranger who uses it up keeps every phone from checking the server, and so from signing
  in, renewing its session or connecting, for as long as they keep at it. The connection's route, `/connect`, answers every ask too, refusing one
  that carries no session token.
- **Backups and updates.** Everything the server keeps is on the volume ("Inside", below); with `DATABASE_URL` the database is beside it, yours to
  back up at the same moment. Nobody else holds a copy: the server sends us nothing, so a volume or a key that is lost stays lost, and the accounts
  made on it can't be opened. Before every update, stop the container (`docker stop sylo`) and copy the whole volume, and keep the copy as private
  as the volume: the server's keys are in it. Then make the container again from the new image on the same volume, as when letting another person
  in ("Run", above): every start runs the database's migrations. Going back to an older image on data a newer one has written is not something we
  have tried, and no trial of the image does it. Where the newer image changed the database, the older one's start stops at its migrations, which
  refuse a version they don't know. The accounts' objects (`objects/`, below) have no such check: the edge refuses nothing a newer image wrote
  there. No trial puts a whole copy of a volume back either: `own-database` puts back the two key files alone. So take the copy before the update,
  and don't go back without it.
- **Connecting the app.** The phone app and the desktop app connect to a server of your own; the web app in a browser does not. In a build that
  offers it, ten quick taps on the sign-in screen's heading, or the heading's own accessibility action, open **Use your own server**; in the
  desktop app, ten quick clicks on the heading, or ten presses of Enter once it has the keyboard's focus. No link and no notification does. You
  enter the address, and the app shows the server's code in four groups: compare all four with the fingerprint in the server's own output ("Run",
  above). The desktop app then names your server where its page can't draw: the window's title is the app's name, the address and the code's
  first group (`Sylo Staging · sylo.example.com · K7MPQ`), and its tray or menu bar menu says `Your server: sylo.example.com · K7MPQ`, until you
  leave it. The App Store and Google Play builds and the desktop app's production release do not offer it yet. Staging's builds do, and a server for
  them is started with `STANDALONE_ENVIRONMENT=staging`, which is for testing only, as it also accepts development devices ("Try it", below).
  In the desktop app, three things do not follow the server you chose. Computer use and Code run through the app's own link to its Sylo, whose
  address is fixed when the app is built (our cloud's, in the apps we release), and an app pointed at your server never hands that link its
  sign-in, so neither reaches your server; and the app's updates still come from its release channel's feed, on our link host.
- **What the image bundles,** and under which licence, is in `NOTICE` beside this file, and in the image at `/opt/sylo/selfhost/NOTICE`.

## Inside

| Process | User (uid) | Listens on | Started |
|---|---|---|---|
| The supervisor (`src/start.ts`, `src/supervisor.ts`) | root | nothing | first: checks the variables, prepares `/data`, makes the first start's secrets |
| PostgreSQL 17 (Debian's) | `postgres` (999) | `/run/sylo/postgres/.s.PGSQL.5432` | unless `DATABASE_URL` is set |
| The database check (`node apps/api/dist/server-database.js`) | `sylo-api` (998) | | with `DATABASE_URL`, before a new server key is made (below) |
| The migrations (`node apps/api/dist/main.js migrate`) | `sylo-api` (998) | | once, before the backend |
| The backend | `sylo-api` (998) | `127.0.0.1:8080` | once its health answers, the edge starts |
| workerd with the edge (`src/workerd-config.ts`) | `sylo-edge` (997) | `127.0.0.1:8787` | once its health answers, the front door starts; a 503 naming a misconfiguration code stops the start, naming it |
| Caddy (`src/caddyfile.ts`) | `sylo-front` (996) | `:80`, `:443` | last |

If any process ends on its own, the supervisor stops the others, newest first, and the container exits 1, so `--restart` starts the whole
server again through the same steps; nothing is restarted alone. `docker stop` stops the front door, the edge, the backend, then Postgres
(fast shutdown), the whole stop within 9.5 seconds, inside Docker's default ten: the first three get at most 1.5, 1.5 and 3 seconds each and
stop in milliseconds, and Postgres's shutdown checkpoint gets what is left (`STOP_BUDGET_MS`, `src/processes.ts`), as on a slow disk it takes seconds. Each process runs as its own user, and the spawn refuses root for any of them.

The volume, `/data`:

| Folder | Owner | Holds |
|---|---|---|
| `postgres/17/` | `postgres` | The inside cluster, one folder per major version; a cluster of another major alone is refused at start with the steps to move it |
| `objects/` | `sylo-edge` | Every account's Durable Objects, in workerd's SQLite |
| `blobs/` | `sylo-api` | The backend's blobs (`BLOB_DIR`), linked into place once checked, so the file system must take hard links (the start checks) |
| `caddy/` | `sylo-front` | The certificates and the ACME account; losing it means new orders, which Let's Encrypt limits per address |
| `keys/` | root, `0711` | `backend.env` (`sylo-api`), `edge.env` (`sylo-edge`), `database.env` (`sylo-api`) and `server.env` (`sylo-edge`, the server's identity key) and `unlisted.env` (`sylo-api`, the key of its challenges for addresses off the list), each `0600`, given its owner and mode again at every start, an empty one stopping the start by name; and `server-id.env` (root, `0644`), the key's public id, which the backend and the edge both read |

One volume is one file system, so the blobs and Postgres share its disk, and a full disk stops both. To keep blobs on another disk, mount a second
volume at `/data/blobs` (`-v sylo-blobs:/data/blobs` beside `-v sylo-data:/data`): the start takes the folder as it finds it, gives it to the
backend's user and checks it takes hard links.

Made at the first start and kept: the session tokens' key pair and the edge's service key (by the backend's own `session-key` and
`service-key` tools), the edge's `HOME_TOKEN_KEY`, the inside database's password, and the server's identity key (by the crypto core, through the
backend's `server-key` tool, run as the edge's user so the backend's never holds it). The backend's `UNLISTED_CHALLENGE_KEY`, which a challenge
for an address off the list is made under so it outlives a restart, is made at any start whose volume lacks it, a volume an earlier image set up
included; losing it only ends such challenges early.

The identity key is never made again over one the volume had: it is the identity of every account on the server, which every app set up for it
pinned, so another key is another server to them, and the accounts on it can't be opened. A start finding `server.env` gone from a volume that had
a key (its id is kept in `server-id.env`) or that a server ran on (any of `/data/postgres`, `/data/objects`, `/data/blobs` or `/data/caddy` holds
anything but a file system's `lost+found`, each written only after the first start made its key) stops, exit 2, naming which, and says to restore
the file from a backup of the volume; a `server.env` that is empty, holds another key than that id, or holds no key, stops it the same way. The
database, the objects and the certificates are written only by a server, but `/data/blobs` may also be a disk mounted there with files of its own.
So when `/data/blobs` is the one folder holding anything, the refusal says only what it found, the key missing and `/data/blobs` not empty, and then
the two cases: if this server ever held accounts, restore `server.env` and `server-id.env` from a backup of the volume, as its accounts can't be
opened without them; if the volume is new and those files are the person's own, move them out of it and start again.
Starting on a new volume instead makes a new server: every app set up for this one stops and shows that the server changed, and the accounts on
this one can't be opened there. Back the volume up whole, or at least `/data/keys/server.env` and `server-id.env`, which are as private as the
volume: whoever holds the key and the address can be the server.

**With a database of your own** (`DATABASE_URL`), a whole new volume shows none of that, so before a start makes a key it asks the database
whether a server already used it: the backend's `server-database` tool (`apps/api/src/server-database.ts`), run as the backend's user with the
backend's own Node, `DATABASE_*` variables, driver and connection settings (TLS, timeouts), so it connects exactly as the migrations will, reads
the version of the backend's schema. Above 0, a server's migrations ran there and every account in it belongs to that server's key: the start
stops, exit 2, says the key is missing and the database already belongs to a server, and gives the two ways on: if this is that server, restore
`server.env` and `server-id.env` from a backup of its volume into `/data/keys`; if the database is meant to be new, point `DATABASE_URL` at an
empty database. A database it can't ask makes no key either: unreachable (no answer, or TLS that fails as `DATABASE_TLS` asks), refusing the
connection (a wrong password, a database that doesn't exist, by its SQLSTATE), or variables the backend can't read each stop the start, exit 2,
in words that name the variable and never its value, and the next start (`--restart`) asks again. Only a database that answers that no migration
ran there gets a new key. The database is asked only when the volume has no key: a kept key is never compared with the database, so a volume
restored from another server's backup, or two servers pointed at one database, are not caught here. Nor are two servers started for the first
time at once on one empty database: each is told the database is new, and each makes a key. Moving to a new volume on the same database
means copying the two key files first, as above, and the rest of the volume with them: the accounts' objects, the files and the certificates
are on the volume, not in the database.

Each file is written whole (written beside, synced, renamed, its folder synced), by its handle: a link at the name beside it is removed, never
followed, and a kept key file that is a link, or not a file, stops the start rather than having its owner and mode set through it. The backend reads its file with Node's `--env-file`, workerd's through a shell running as its user. The role's
statement runs in single-user Postgres with `log_min_error_statement=panic`, so a failing one is never echoed, password and all, to the output.

The certificate: an IP address's from Let's Encrypt under its short-lived profile (six days, renewed in the window Let's Encrypt's renewal
info names, or at half its life), a name's under the default profile. Caddy keeps serving an expired certificate when renewals fail, so the
health check (`src/health.ts`) fails on one.

## Try it

`src/trials.ts` runs the trials in Docker, on this machine or a CI runner, with every name prefixed `sylo-selfhost-image` (`--prefix` names
another, so trials from two checkouts on one machine never meet) and ports 18443, 18444 and 18480 on loopback:

```sh
node --conditions=@sylo/source apps/selfhost/src/trials.ts --image sylo-server          # missing, frontdoor, start, paths, forged, signin, identity, restart, kill, limits, outside, own-database, caps, pebble, walk
node --conditions=@sylo/source apps/selfhost/src/trials.ts --image sylo-server --key-file apps/edge/.dev.vars turn kill-turn measure
```

`frontdoor` runs the image's Caddy with the Caddyfile the start writes and a stand-in on each upstream's port (`src/front-probe.ts`, mounted into the
container for the trial), and reports what each upstream received: the path split's cases (`..` and `%2e%2e` segments, an encoded slash, a doubled
slash, capitals, a trailing slash), the address headers when a client forges `CF-Connecting-IP`, `X-Real-IP`, `X-Forwarded-For` and `Forwarded`, and
one request from outside the container through a published port, with the address it arrived as. `paths` asks the same paths of the whole server and
checks each answer and which layer gave it, and asks the desktop window's health check (a GET of `/.well-known/sylo-server`) from each of the window's
origins, `https://tauri.localhost` and `tauri://localhost`: the edge's 404 must carry `Access-Control-Allow-Origin: *`, the one thing that lets the
window's page read it, and still does after 125 asks from one source. `forged` sends 40 pairing lookups that find nothing, each forging another `X-Real-IP`, and expects the
31st to wait: the backend counts each by the address it really came from, so a forged header buys no new allowance. `signin` tries the printed code.
`restart` stops and starts the server, which keeps its keys and database; a wrong code tried after it on the challenges a listed and an unlisted address
were given before it answers alike; and a start on the volume with `unlisted.env` taken off, as an earlier image left it, makes that file again and
keeps every other key.
`identity` asks the server for its proof through the front door as an app does, with the crypto core of the repository's own build as the app's: the
proof verifies, the fingerprint the client computes from the proof's key is the one the banner printed, an install pinned to that key passes and
refuses a replayed answer and one for another address, the key files have their owners and modes, the edge's log of the route holds its status alone,
a restart prints the same fingerprint, and a server on a fresh volume (published on 18444) prints another, at which the pinned install stops
(`server_changed`); the banner, the proof and the backend's start line name the same release. `outside` serves on a second Postgres container standing
for the person's own, the inside one never started, and a start with its key files removed stops on what the volume holds. `own-database` starts
servers on volumes of their own against another such Postgres: a new volume on the empty database makes its key; a new volume on it once a server
used it stops, exit 2, before any key or migration, its words naming neither the address nor the password; with the first server's two key files
copied onto that volume it starts and prints the first's fingerprint; and a wrong password and a host nobody answers for each stop the start, with
no key made. `caps` starts and stops the image with the least
capabilities above (as a host's network takes them, and with `no-new-privileges` on Docker's own), and with none. `pebble` gets a certificate from
Pebble, Let's Encrypt's test server, on a Docker network of its own (`--renewal` waits for the unattended renewal of its ten-minute certificate).

`walk` is a person's first use of the image as shipped, on a server of its own published on 18444: the address on the list signs in by the code the server
printed, naming the identity of the terminal client's device; an address not on the list gets the same answer, no code is printed for it, and a code tried for
its challenge is refused; then the terminal client (`tools/chat`) enrolls as the account's first device and sends a message, and the answer comes back to it from
a stand-in model. The stand-in (`src/model-stand-in.ts`, mounted into a container of the image as the probe is, and left out of the image) is an https server for
the model provider's host the image carries (production's `MODEL_BASE_URL`), with a certificate from a root it makes at its start; it answers a turn's streamed
call, a call that isn't streamed and embeddings with fixed words, and prints, for each call, whether it carried the person's key as its bearer and
`provider.zdr` with `data_collection: deny`, never its content. The server is the image unchanged but for three things of the trial's: the provider's host name
resolves to the stand-in (`--add-host`), the stand-in's root is put among the system's certificates (`/etc/ssl/certs/<its subject hash>.0`, where workerd reads
them on Linux), and `STANDALONE_ENVIRONMENT=staging`, as the terminal's device is a development device. The two share a Docker network in a documentation range
(`198.51.100.0/24`), which the edge's outbound filter takes for public, as it takes the provider's. So the walk shows the edge reaching the address it carries
over TLS it checks, with the person's key and the routing that keeps nothing, and a reply reaching the device through the front door. It doesn't show what the
real provider answers, or which models it serves; nor a name resolved by public DNS, a root a public authority holds, or signing as production, which refuses
a development device. The image's workerd, with the edge's network settings and without that root, refused the stand-in's certificate (tried by hand).
The terminal is pinned to the server by the key id a first proof gives (`SYLO_CHAT_SERVER`), as the server's heads require. A second device joining by its
typed code is not walked: the terminal client is a joiner only (`pnpm chat lab join`), and the side that types the code and approves is the app's
(`apps/app/src/core/pairing/approver.ts`), on the app's own device and presence check, which a trial would need to drive from a development device.

The second line signs dev users in through the front door with the terminal client (`tools/chat`) and talks to the model. A standalone server
takes no dev sign-in, so the trial first builds an image of its own, `sylo-selfhost-image:trial-local`, from the one named: `FROM` it, with
`src/trial-deployment.ts` copied over `deployment.ts`, which runs the edge and the backend as `local` and takes the dev users' public keys
(`SYLO_TEST_DEV_SIGN_IN_KEYS`, made by `pnpm --filter @sylo/chat dev-key --env local <user>`). The key is read from the file and handed to Docker
by name, never printed.

For testing only, not for a server people use:

| Variable | For |
|---|---|
| `SYLO_TEST_TLS=internal` | Caddy's own authority; its root is `/data/caddy/pki/authorities/local/root.crt` |
| `SYLO_TEST_ACME_DIRECTORY`, `SYLO_TEST_ACME_ROOT` | Another ACME directory, and the root inside the container that signs its certificate |
| `SYLO_TEST_RENEW_INTERVAL` | How often Caddy checks for renewal, 10 minutes unless set |
| `SYLO_TEST_PUBLIC_PORT` | The port a trial maps 443 to, so the backend's origin names it |
| `STANDALONE_ENVIRONMENT=staging` | The server checks and signs as staging instead of production, so it accepts staging builds of the apps and development devices; unset, `production`, what the store apps sign as; any other value is refused |

The certificate for a real public address can only be tried on a machine the internet reaches: run the image there with its address, then
`echo | openssl s_client -connect <address>:443 2>/dev/null | openssl x509 -noout -issuer -dates -ext subjectAltName`.

## Tests

`pnpm exec vitest run --project "selfhost (node)"`: the variables and their refusals, the mapping, the models a person names and what the server says
of them, production's carried
settings, the workerd configuration, the Caddyfile, Postgres's layout, the first start's secrets and the key files on a kept start, the person's own
database's answers and what each makes of the key, the processes' users and stop times, the supervisor's order and stop, workerd's pin, and the
Dockerfile's pins, ignore list and shipped sources. None needs Docker; the key files' modes and links are tried on a real file system where the
platform keeps them (not on Windows). The database check's own tests run in the backend's project (`apps/api/src/server-database.test.ts`), against
its test Postgres.

## Upgrades

An image's workerd and edge bundle come from one lockfile, so they move together. workerd marks its on-disk storage experimental and promises
nothing across versions: a workerd bump is tried against stored objects before it ships. PostgreSQL's major version moves only with a script
that upgrades the cluster beside the old one (`postgres/<major>/`); until one exists, an image with a new major refuses the old cluster.
