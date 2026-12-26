# Architecture

Sylo is someone you text: one being, "your Sylo", that takes care of life admin for you. This page explains how it runs and, above all, who holds
what. It describes the design being built; not every part exists yet.

## In short

- **Your Sylo runs on Cloudflare,** as one Durable Object per person. It runs the loop that talks to the model and uses tools, sleeps when nothing is
  happening, and keeps the keys it was given only in memory, only while it's awake.
- **Your data is stored by our backend,** a Node service with Postgres and an object bucket on Railway, only as ciphertext. The backend never holds a
  key that opens it.
- **The keys stay on your devices.** Your Sylo reads your data only under an **intent**: a short statement one of your devices signed, naming which
  parts of your data, for what, and until when.
- **Background work,** such as a routine at 07:00 while your phone sleeps, gets its keys from a separate **key-release Worker**. It hands them over
  only when the routine is due and within the budget you signed, and every release shows in your Unlock Log.
- **Entering a card to pay** needs an **approval** signed on your device. The model can't grant one. A few other things ask you
  first: a change to the Vault or to your devices, a routine you sign, a login set to "Ask me first" or used on another page of its site, a call at
  Conservative, an action you asked to see first, and on a linked Mac a payment word, Sylo's own install step or a folder set to Ask. The rest of what
  you asked for runs, a send to other people included.
- **An account starts on a phone or the desktop app.** Every other device, and every browser, joins through one already signed in, by
  scanning a QR or typing the short code under it. A browser holds no keys: the device that approves it signs a **grant** for 12 hours or
  30 days, and your Sylo reads under it only while that browser is connected.
- **Tools are a command line.** The model has one tool, `sylo`, and calls `sylo <namespace> <action> [flags]`.
- **One place per environment.** Production: every person's Durable Object lives in Cloudflare's US jurisdiction and the backend in Railway's US East
  region. Staging: the EU jurisdiction and Railway's EU West region. A jurisdiction is a guarantee of where an object runs and stores, and it is
  for good: an object never moves to another. Model calls leave that place, with zero data retention at the provider, except a short video clip, whose words and picture go through OpenRouter to MiniMax, which keeps the clip briefly. A phone call's audio and live text are processed in North America, by Telnyx and the call's own
  object; its turns run where your Sylo is, and what is kept of it is sealed, there.

## The one loop

There is one loop. Every account on every deployment runs it, in the cloud and at a home: there is no list of accounts, no setting, no route and no
variant that picks another. A turn or a task is the same agent with the same commands, context and prompt, and it does what the person asks with
every tool it has; a task is the main thread with a brief. Nothing holds, asks first, refuses, caps, redirects, hands over or judges work by its
wording. What bounds it is the nine pillars in [`AGENTS.md`](../../AGENTS.md) ("Hard rails"), each enforced at one boundary:

| Pillar | Its boundary |
|---|---|
| Secrets never reach the model | the fill path: the device after its unlock, or the sealed copy for a login set "On its own"; the value never enters a command's context |
| A payment needs a confirm on the person's device | `sylo browser pay` and the approval desk, against a device-signed approval naming that payment |
| The account's spend ceiling, and metering | `apps/edge/src/account-spend.ts` and the metered layer (`apps/edge/src/model/`, the phone line, the Composio adapter) |
| Keys, sealing and intents | the Rust core in `crypto/`, the object's keys, the key-release Worker |
| One Durable Object per person | the object's instance fields; the edge's routing by account |
| Zero data retention on every model call | the check in `apps/edge/src/model/` before a call leaves |
| Identity: who the person is | where a message's origin is decided: Slack or another channel is never the person, a card's answer counts only from their own device, code runs only on a machine they opted in |
| The person's own settings | "Remember new things", left-out topics, the sensitive mark, each login's own switch |
| The loop ends at 12 identical laps | the run's lap count (`STALL_END_AT`) |

A capability one place has and another doesn't (a ghost chat, the Uncensored model, a computer's hands) is a field of `Services` that the place fills or
answers `notHere(...)` ([`home.md`](home.md), "How it differs from the cloud"), never a mode. A change adds no mode, flag or variant that switches how
the loop behaves; code that meets one takes the side the loop runs and deletes the other.

## The shape

```
   Apps on your devices (hold the keys)        Terminal client (development)
                     |                                    |
                     +------- WebSocket and HTTPS --------+
                                       |
+--------------------------------------v---- Cloudflare, one jurisdiction ---+
|                                 edge Worker                                |
|                                      |  routes to the person's object      |
|                                      v                                     |
|                 your Sylo: one Durable Object per person                   |
|                 the loop, the `sylo` command line, sealed storage,         |
|                 keys in memory only while awake                            |
|                       |                    |                    |          |
|                       v                    v                    |          |
|              key-release Worker    the person's box:            |          |
|              and its per-person    browser and computer         |          |
|              Durable Object                                     |          |
+-----------------------------------------------------------------|----------+
                                                                  |
                    signed requests, reads under an intent        |
              +---------------------------------------------------+
              v                                                   v
+------------- Railway, one region ------------+        model and search calls:
| api (Node), Postgres, a bucket               |        OpenRouter, with zero data
| accounts, devices, key bundles, sealed       |        retention; a search API
| records and blobs, routine deposits, the     |
| Unlock Log, notifications, billing,          |
| our error tracker                            |
+----------------------------------------------+
```

## Components

| Component | Runs on | Holds | Code |
|---|---|---|---|
| `edge` Worker | Cloudflare | Nothing. Checks session tokens and routes each connection to the person's own Durable Object; takes a provider's OAuth redirect and hands the code to that person's Durable Object, which exchanges it and seals the tokens | `apps/edge` |
| Your Sylo (the `Sylo` Durable Object), one per person | Cloudflare; production: the US jurisdiction; staging: the EU jurisdiction | Sealed working state, run and schedule metadata; keys in memory while awake | `apps/edge`, `packages/loop`, `packages/cli` |
| `keyrelease` Worker and its per-person Durable Object | Cloudflare; production: the US jurisdiction; staging: the EU jurisdiction | The master secret, bound to this Worker alone; per person, the pinned identity key, the verified key-bundle head, budgets, last-seen stamps and the head of its signed release log. No user data, no deposits | `apps/keyrelease` |
| Browser box | Cloudflare, a container your Sylo's own Durable Object owns and starts for a browser task, a `sylo computer` call, or a page `sylo web read` can only read in a browser (the `durable_object` scheduling policy); locally, Docker | Google Chrome on neko's display, streamed to the person's devices over TURN, and a broker that carries out your Sylo's calls, the code your Sylo runs among them (your Sylo's computer, below); no model, no key of the person's, no policy. What tasks and runs left in `~/Sylo`, and the coding programs' sign-ins once the person signed in, while it runs. The opened logins while it runs; a filler's one-time key for each browser task, which opens a saved login a phone sealed to it for one fill; nothing once it parks: 10 minutes after the last of the browser tasks, coding runs, `sylo computer` calls and viewers holding it lets go, 15 while a task waits on the person. Its time up is booked to the account's day every few minutes while it runs, and the account's ceiling is the one bound on it | `apps/browser`, `apps/edge` |
| `api` backend | Railway; production: US East; staging: EU West | Accounts, sessions, devices, key bundles, sealed records and blobs, routine deposits, the Unlock Log, push tokens, billing | `apps/api` |
| Postgres and a bucket | Railway and Cloudflare R2; production: US East and the US jurisdiction; staging: EU West and the EU jurisdiction | Ciphertext and content-free metadata | |
| Error tracker | Railway; production: US East; staging: EU West; self-hosted GlitchTip | Content-free error events | |
| Apps | Phones and desktops (full devices); browsers | On a full device, the keys; in a browser, only a session key of its own and the grant naming it | `apps/app`, `apps/desktop`, `crypto/` |
| `PhoneCall` Durable Object, one per phone call | Cloudflare, North America (a location hint) | Nothing that opens anything: the call's audio in memory, at most 5 seconds of it, sealed as it arrives into 5-second parts under keys wrapped to the person's `conversation` public key; the sealed parts until your Sylo has stored them, then nothing | `apps/edge` |
| `Chat` Durable Object, one per chat between two people | Cloudflare; production: the US jurisdiction; staging: the EU jurisdiction | Nothing that opens a message: sealed messages and key sets, the signed talk cards, and the plain facts of rule 3 of the [chats spec](../specs/chats/v1.md). No Sylo has a part in it. Closed on production and on a standalone server, in code | `apps/edge` |
| Link Worker | Cloudflare, at `link.sylo.im` (`link.staging.sylo.im` on staging) | Nothing. Serves the files that let a pairing QR's link open the app, and a page that sends a phone without the app to its store | `apps/link` |
| Hub | Cloudflare R2, a public bucket per environment (`sylo-hub-production` for `hub.sylo.im`; `sylo-hub-staging` for `hub.staging.sylo.im`), keys under `v1/` | Nothing of anyone's: the catalogue of souls, skills and apps, reviewed by us and signed offline, fetched by hash with no account named ([hub spec](../specs/hub/v1.md)) | `apps/hub` |
| Terminal client | Developer machines | Development tokens and, for tests, a development device key in a file, which production refuses | `tools/chat` |

The Rust crypto core in `crypto/` runs every keyed operation, on the devices natively and in the Workers and the backend as WebAssembly.
TypeScript calls it and runs no protocol crypto of its own.

## Your Sylo's Durable Object

- **One per person, never shared.** The edge Worker verifies the session token (signed by the backend and checked with its public key, with no round
  trip) and forwards the WebSocket to the object named by the person's id.
- **Connections** use WebSocket hibernation, so an idle connection costs nothing. Several devices can be connected at once, and every frame fans out
  to all of them.
- **The thread never blocks.** Every message is stored sealed and acknowledged at once, deduplicated by its client message id, then goes to the
  front turn, steers a running run, or waits in the queue. A ghost chat's message (offered on staging and locally) is the one exception: it is answered from the object's memory, never stored, and the app holds its transcript (`apps/edge/src/ghost.ts`, client protocol rules 1127 to 1134).
- **Frames are handled in order,** one at a time across their awaits, so acknowledgements keep the order messages came in and no connection
  misses a message between its replay and its opening. One frame waiting on something that never comes can't hold that queue for long: past
  10 seconds the frames of other connections start without it (a connection's own stay behind it), a new connection's `hello` starts after a
  second, and the frame is logged by its type. A connection's replay is read again when anything went out while it was read, so one opened
  beside a frame let go still misses nothing. Any event of the object still running after a minute is logged too, with what holds the queue.
- **One lock order: the frames' queue, then the runs' lock.** A frame in the queue may take the runs' lock (a deleted message or an erased
  thread forgets the steps that copied its words, a session's start hands queued messages to their runs, an import moves its run); code
  holding the runs' lock never waits for the queue, since a frame queued there may be waiting for that very lock. What a run says goes
  through the queue, so it is committed with the lock let go: a run's question between two turns of the lock, a run's last line before the
  rest of its end takes the lock again. The queue's 10 second hold limit stays, as a guard for anything else that waits too long.
- **The alarm always ends inside the runtime's wall limit.** Cloudflare ends an alarm still running at 15 minutes and resets the object with
  it. Each of the alarm's steps has a budget (a minute for each step before the drive, the drive until shortly past its 13 minute slice,
  four minutes for each background pass) and the whole alarm 13.5 minutes: a step past its budget is left running, logged by name, and the
  alarm asks for the next one and returns. The next alarm skips a step an earlier one left running rather than start it beside itself (the
  drive excepted, which is made for that), until it has run so long it is taken for lost. Calls to a phone call's own object, and
  `storage.sync()`, fail after a limit rather than wait with whatever awaits them.
- **A person's message never waits for background work.** The object runs one alarm at a time. The steps before the drive (a call's line
  time, routines and reminders coming due) may each take their minute: a turn already due as the alarm begins (the message's own alarm, as
  its batch closes), or that comes due while they run, starts inside the alarm at once. A step that takes over 5 s within its budget is
  logged by name (`alarm.step_slow`, as `alarm.step_overran` past it), and a turn a message waited over 5 s for logs the wait
  (`turn.waited`). Its background passes (the sweep, the feed, the articles and the rest) come after the drive and may take minutes. A
  turn that comes due while they run, which the drive can no longer start, makes them give way: the pass running is left to end on its own,
  the rest wait for a later alarm, and the alarm returns, so the next one starts the turn at once. The feed's pick from the shared pool, when the person waits on it (an open, a pull), never waits for a pass: it goes before the next one, and beside the one that is running. A turn whose model fails before it wrote a word, for a reason that may pass (not a rate limit, which
  keeps its own notice), is tried once more, afresh, with the same messages (`turn.retried` in the logs), unless the person pressed stop as it failed, which ends it as a stopped turn. When that fails too and the turn did nothing
  (a command that only read does not count; one whose handler ran and failed, or was cut off, may have taken effect and does), the person is told plainly once and those messages go back on the queue, held until a message of
  the same chat newer than them arrives: no alarm in between starts a turn on them, so a broken model is not asked again and again, and
  another chat's messages are neither held by them nor let go by them. A turn that had acted is not put back, since the next turn would do it
  again; its notice says some of it may already be done.
- **Presence** (`idle`, `thinking`, `working`, `making`, `needs-you`, `sleeping`) drives the hedgehog the apps show.
- **The loop** is built on the `Agent` of pi (`@earendil-works/pi-agent-core`, open source). A short front turn answers fast and hands anything
  slow to background runs, as many at once as the person chose (32 unless they chose another number), each with its own checkpoint. Runs can be steered by later messages, cancelled, and can ask you
  something and wait. There is one loop, which every account on every deployment runs ([The one loop](#the-one-loop)). Code the model runs for its sums and tables, with no network and none of the person's data, is [`offline-code.md`](offline-code.md). The loop keeps its work across turns, with commands and results replayed, summaries
  of long conversations and long runs, and the blunt rule over all of it ([`loop-history.md`](loop-history.md)). How the loop works, and how to change the way your Sylo behaves,
  is in [`packages/loop/README.md`](../../packages/loop/README.md).
- **Mepedia's pipeline.** What the person says becomes facts, the facts become pages: capture, filing, dreaming, the rebuild queue, writing, links and indexing,
  run in that order by one desk with one ledger ([`mepedia.md`](mepedia.md)).
- **A promise to keep watching is backed or withdrawn.** Only a routine, which the person signs on its card, keeps watching or checks back after a
  turn; a task does one job. When a message turn has ended on a plain reply, or on starting a plain task (the words it said beside the task or in
  its helper note; that question also reads what the person asked, since a reply beside a task nearly always says it will report back), and set up
  no routine and read no card outcome, the object asks one small yes/no question of the turn's own model (never the background model: a reply can
  carry a sensitive fact) whether that reply promised to keep watching, check back or tell them later, in any language. The turn is already over and
  its reply shown, so the person waits on nothing; the question gives up after 6 seconds. On a yes the object starts one follow-up turn with a note
  to set a routine up or say plainly it isn't set up. A message from the person, a stop, or any other turn starting cancels the question, and a
  follow-up that has waited more than 2 minutes to begin is dropped. The follow-up is silent if it has nothing to add (a routine or task they
  already have does the job; a task started in the turn that was asked about is not one), is never asked about itself, changes no notes or pages,
  and takes no steering: a message that comes while it runs waits for its own turn. It adds no frame and no field to the client protocol.
- **Long work** runs in slices driven by alarms, each ending before the platform's wall-clock limit, with a sealed checkpoint after every step. A run
  cut off by a restart or a deploy resumes from its last checkpoint once keys are back. Every consequential action carries an idempotency key, so
  it never runs twice. The platform may start a restarted object's first alarm minutes late (measured on staging: 78 to 231 s after a deploy that
  cut one), so until that alarm begins, the object drives its own turns and runs, in a drive it opens itself (`Sylo.#driveAt`, the one place every
  ask to drive passes) and hands to the alarm when it begins. A message or a cut run therefore starts within seconds of the keys being held
  (plaintext: at start-up; sealed: a device's session or a task's key), whether or not any alarm has run. The hosted drive is never entered from a
  frame's handler, only from a timer, so the frames' queue never waits for it; it drives nothing before the object is ready, nothing beyond the
  keyed tasks while only a task's key is held, and nothing in relay mode, while handing over to the other kind or during a move. `drive.hosted` and
  `alarm.first` (its `after_ms` counted from the instance's start) are the standing measurement of the platform's delay.
  A run that yields its slice (after about 3 minutes of steps) is driven again through the same place at once: inside the alarm's drive while that
  has a minute of its slice left, else by the next alarm. It never waits for a fresh alarm that cannot start while the open one lingers.
- **Sleep takes the keys.** The object's memory is discarded when it hibernates (seconds after it goes idle with nothing pending), when it's evicted,
  and on every deploy. Released keys go with it, which is the point. It holds the keys while any of your devices or a linked computer is connected, and drops them an hour
  after the last one goes and its work ends (`IDLE_TAIL_MS`, `apps/edge/src/sylo-timing.ts`).
- **Storage** holds only sealed checkpoints (the transcript, run state) and content-free metadata (run ids, statuses, the schedule, timestamps).
  Sealing uses public keys, so writing needs no secret. Durable data goes on to the backend as sealed changesets; the object's copy is a working
  cache.
- **Isolation.** Objects of one class share an isolate, so per-person keys, tokens and decrypted state live only in instance fields, never in module
  scope, caches or singletons. A lint rule and a two-person test enforce it.

## The `sylo` command line

- **One tool for the model,** taking one command line: `sylo <namespace> <action> [--flag value]`. `sylo help` lists the namespaces and
  `sylo help <namespace> <action>` prints an action's manual. The system prompt carries only a short index of namespaces, which keeps the prompt
  prefix within its limit as the catalogue grows.
- **The prompt budget.** `packages/loop/src/prompt-measure.ts` holds the prefix, at its largest, to one limit: 9,000 tokens (`PREFIX_LIMIT`, `packages/loop/src/prompt.ts`), measured at the largest catalogue (the `test` namespace, the sandbox and Remote included); its
  snapshots (`packages/loop/src/__snapshots__/prompt-prefix*.txt`) show each part. The measure includes the worst case of every part that
  varies with the person: the settings line with the Macs and paired browsers that fill the 8 hosts a person can link (each name cut to a share of 72 estimated tokens, 24 at most) and the guided start's
  note. The largest, the conversation of a person with a Mac who added Remote, measures 7,776, which leaves 324 to spare. A new line in the prefix moves or trims something else; the rail is never raised. Detail that only one action
  needs goes in its help page or in what the command answers (a refusal's hint says what to tell the person), where the model reads it when it
  needs it, and a rule that guards the person's data, money or approvals stays in the prefix unless code enforces it.
- **A prompt a provider can cache.** A provider reads a request from its first byte and reuses what it read before up to the first byte that differs, so what
  comes before the history never moves between calls. The system prompt holds the core, the commands, the home files, the person's settings and the day
  (`Today is Tue, 3 Nov.`, never the minute). Everything that changes from one turn or run to the next (the clock, the tasks going, Lately, the guided start,
  which computers are online) is one block, `tailText`, that the run puts as a user message after its brief or the person's new message
  (`AgentRunOptions.state`, opening with `STATE_NOTE`); it stays where it was put for the rest of the run. A system note written mid-run stays where it was
  written (`apps/edge/src/model/request.ts`, `notesInPlace`) and never folds into the prompt. A conversation asks the endpoint that served it last first
  (`provider.order`, no id is sent), and a task the one that served it; a stalled or failing endpoint still falls over. A call with no conversation or task behind it (a judge, a label, a background read) asks first the endpoint that last served the same instruction, for the same 10 minutes (`HeadPins`, `apps/edge/src/model/provider-pin.ts`; in memory, keyed by the model, purpose and a hash of the instruction). Each model call's log line ends with the
  share the provider read from its cache (`cache_hit_pct`), and a call whose request changed from the series' last (or went to another endpoint) logs the
  cache's account as its own `model.cache` event right after (`cache_hit_pct`, `cache_stable_pct`, `cache_changed`, `cache_same_endpoint`, `cache_gap_s`;
  `apps/edge/src/model/cache-trace.ts`, `logModelCall`): the share of the request before its first changed part and which part it was (the tools, a paragraph
  of the system prompt, a message by its place), so a hit far below the stable share is the provider's and one at it is ours. It is its own event because a
  `model.call` fills the 16 fields your Sylo's record keeps before the cache's; a call that only grew on the same endpoint adds no row. The watch keeps only a kind, a length and a hash for each part of the
  last request (never the request, or a picture in it) and survives the object's restarts. A miss counts against an endpoint only when the call before it was
  under 90 s old (a provider's cache lasts minutes, and a person's pauses are longer), a poor mark lasts 30 minutes, and a pin lasts 10 minutes past the
  last call it served, so a cold conversation is routed freely again. A skip list is made in one place (`skipping`, at most 8 slugs), so it can never fail a call.
  **A person's series pins are made in one place** (`SeriesPins`, `provider-pin.ts`, over that object's own storage; nothing of it is shared across people). A task
  starts with no endpoint of its own, yet every task of a person begins with the same prompt head, which the endpoint that last served any of their tasks
  still holds: while a task's own pin holds nothing, it asks that endpoint first (the runs head, `model.runs`, the same 10 minute lease), unless it is marked
  poor; a task that has an endpoint of its own never reads it, and the conversation neither reads nor writes it (measured 11-09: the conversation's endpoint
  does not hold the tasks' head). What the calls show of an endpoint's cache (`CacheHealth`, `model.health`: strikes and poor marks by slug, at most 16) is one
  table per person for the conversation and every task, and a call whose prompt is under 2,048 tokens is never judged, since a good endpoint reads nothing under
  a cache's minimum. A series leaves out the three poor endpoints marked last at most, and an endpoint a call asked first that then stalls is let go by the
  series' pin and is not asked first again in that call, whether the pin, the turn's re-ask or the runs' head would give it back (a refusal that names no endpoint retries once without the pin and the marks, and that retry is one of the call's `maxRetries`). The first deploy drops the conversation's existing poor marks, which were kept under `MODEL_CACHE_KEY` and are now kept under `MODEL_HEALTH_KEY`: at most 30 minutes of marks, so the bench's first rows read cold. `model.cache` carries
  `pinned` (`own`, `seed` or `none`) and logs a series' first call too when it was seeded. Measured on the bench of 11-09: most of the large misses left after
  the restart fix were runs' first calls on a cold endpoint, and calls on Cohere and Particle AI, whose caches read nothing.
  **A turn's state block is part of its history.** The block a turn was sent follows the person's message it answered, and is kept with the turn
  (`packages/loop/src/state-ledger.ts`) and replayed after that message in every later turn's history, verbatim. The loop replays a turn's work
  (its commands and results) and places it after the block, where the turn's own request had it, so what one turn read is a prefix of what the next reads and the
  provider's cache reaches the end of the last turn. The lines a turn put after the person's words (recalled notes, connected apps, the vault line, tasks that ended lately)
  are kept with the block and replayed after those words too, so the message is read as it was sent. **What was replayed never outlives what it quoted, and that
  is judged when the history is read, from what is kept then.** The entry keeps, content-free, the notes its recall and Lately quoted (number and the stamp of their words)
  and whether any came from outside the person (`StateQuote`); a later turn replays it only if every one of those notes is kept now with the same words and may
  still be shown (`HomeDesk.standing`: not forgotten, edited, archived, sensitive or about a topic they leave out), so the very next turn after a forget, a message
  deleted, a sweep's supersede or a mark of sensitive replays none of it, and so does the first turn after a restart, with no signal to have been heard. An entry that
  quoted outside words keeps that mark: the turn that replays it is marked as the turn that first showed them was (`replaysOutside`), so a send nobody asked for is held.
  What no note id vouches for (the line of Personal Info and the people they book for, a Vault login) moves a count in storage, `states.epoch`, at the write itself
  (`Details` keeping the profile, a device's `vault.delete`, and every erasure of the work ledger: a thread, a message, `sylo ledger clear`), and no entry kept under an earlier count is replayed. Nothing at or below the history floor (`history.floor`, see [`loop-history.md`](loop-history.md)) is replayed with its block: the stricter rule of the two wins
  where records and blocks meet. Erasing a thread deletes its record (`state/<thread>`) and the records of its work (`work/<thread>`)
  with its other checkpoints (rule 468). Anything that replays a turn without its block puts the cache's break at the block. Likewise the memory index
  (MEMORY.md, near the start of the prompt) is not remade for a note added while the conversation is warm (a turn within 5 minutes of the one before): it
  changes after a longer pause, which costs nothing as the cache is cold, and at once when a note, a page or a topic it was made from goes, changes or turns sensitive
  (`HomeDesk.#steadyIndex`).
  **What became of the buttons a turn showed is part of its history too.** A turn that asks with `sylo chat ask` never sees its own card, and the history holds only its
  words, so the edge (`ChoiceCards`) tells the loop once as each card settles and the loop writes one note of it (`packages/loop/src/card-notes.ts`: the question and
  options as data, and that they were tapped, left for the person's words or ended, and shown). The note is kept in the checkpoint store (`cards/<thread>`, not in the
  state entries, which an epoch move retires and whose epoch this says nothing against) under the asking turn, keyed to the newest message that turn answered
  (never to the nearest reply in time), written once and replayed as written after that message in every later history: the same bytes in the same place, across
  restarts and deploys. A card still waiting is told to the turn that begins at the tail, after the newest message, and kept nowhere.
- **Definitions are the source of truth.** Each action has flags with plain types, a help text, a gate class (read or consequential), output limits
  and a handler. Help pages are generated from the definitions.
- **Help before consequence.** A consequential action (send, buy, book, fill, delete) refuses to run until its help page has been read in this run.
  The refusal returns the manual, so the retry is the same call.
- **Handlers get a context, never globals.** `ctx` carries the person's store, connectors, browser, cards, approvals, clock and a guarded `fetch`. In
  the Durable Object it's built from the object's bindings and instance state; the same catalogue also builds as a Node binary whose `ctx` talks to
  a Sylo over HTTP.
- **No credentials in output.** Handlers attach tokens themselves, every result is redacted, and vault values are filled, never returned.
- **No shell, for now.** Our own parser reads the command line. The Durable Object runs no model-written code; that runs only in the person's
  browser box (your Sylo's computer, below).

## The backend

- **One stateless Node service** (`apps/api`: Hono, Postgres, our own migration runner) and an S3-compatible bucket for blobs.
- **It serves** sign-in and sessions, devices and signed key bundles, sealed records (kind, id, version, ciphertext, compare-and-set) and blobs,
  routine deposits, the Unlock Log, notifications and billing.
- **Who may read sealed data:** your apps, with your session; and your Sylo, with a signed service request **plus a valid intent** for you. The
  backend checks the intent against your key bundle and logs the read. A bug in one Sylo can't fetch another person's data, and a stolen service
  key alone can't bulk-read anything.
- **It never sees a key that opens your data.** Connector tokens are sealed by your Sylo the moment it exchanges the code, under a sub-intent your
  device signed as you consented; the backend gets only the sealed record.
- **Cloudflare reaches it** over public HTTPS with signed requests; nothing on Cloudflare connects to the database. If the backend is down, your
  Sylo keeps chatting from its sealed working set and queues its writes until it's back.

## Keys

- **Account root key,** made on your first device and wrapped by your recovery words, a passkey and, later, a password. Identity keys derived from
  it sign every change to your key bundle; a bundle change without that signature is refused.
- **The Emergency Kit saved for you (phones only).** "Save it for me" keeps the 24 recovery words, for that one account, in the phone's own
  credential store: iCloud Keychain on iOS (a synchronizable item, readable only while the phone is unlocked), Google Block Store on Android, offered
  there only where Google can back it up end-to-end encrypted (a phone without a screen lock keeps nothing). The app cannot tell whether iCloud Keychain
  or Google's backup is on, so it says only that the Kit is saved to the phone's secure store and syncs if that is on, never that it synced. It is
  offered only after the person has looked at the words once, and the screen says before the tap who could use it (anyone who gets into the Apple or
  Google account and knows one of the person's device passcodes). A lost or replaced phone then finds it at sign-in ("I found your Emergency Kit.
  Use it?"); if the backend says it doesn't open the account, the person is told it may be out of date and chooses to try it again or type their
  words, and the app never deletes it on a backend's answer. Through the store it goes nowhere else: not to our servers, not to the model, not in a log
  or an error event. The store is only ever written after the account has taken the words' wrap, so it never holds words the account may not have (a save that fails
  on the network or is refused leaves it as it was, and a save whose answer was lost is checked against the wrap the account serves before it counts; a store
  that then fails is said on screen, the account having the words and the words still shown). One window is left and is not closable on a phone: the app
  closed between the account taking the words and the store being written leaves the Kit on the old words, which no longer open the account; sign-in then
  says it may be out of date and the person types their words. A phone whose store cannot be read is not asked and writes nothing: any saved Kit is removed
  once the new words are saved. New words made in Settings
  replace it only if the person agrees (the default); saying no removes it once the new words are saved, since its old words no longer open the account
  and would only fail as out of date at sign-in. Settings has "Remove saved Emergency Kit", which says it is removed only once the store says it is gone.
  A plain "I've saved it" never writes to the store. Deleting the account deletes it (a device removed from an
  account that lives on leaves it: the item is synced to every phone on the Apple or Google account); signing out leaves it, keyed by account so
  another account never finds it. The trade-off is chosen: anyone who holds the person's Apple or Google account and a device passcode can open the Kit.
- **"Save a copy" (phones only).** The Kit as a one-page PDF handed to the system share sheet, so the words go wherever the person sends it: iCloud Drive,
  Notes, Mail, AirDrop, Drive and the like, some of which are not end-to-end encrypted. The screen warns before the sheet opens ("Anyone who gets this
  file can open your Sylo. Keep it somewhere private."). The file is written to the app's cache under a random name, with complete file protection on
  iOS, removed when the sheet is done (on Android ten minutes later, so a slow share target can still read it) and swept at every launch by its file name, so a killed app's copy goes at the next one. It never reaches our
  servers; what the person's apps do with it is theirs.
- **Scopes.** From a data key under the root key come secrets for each part of your data: `core` (memory, your Sylo's instruction files, profile
  facts), `conversation`, `connectors` (tokens), `files`, `profile` (browser cookies), `workspace` (the backups of your Sylo's box's home
  folder), one per routine, and `vault`, which is never handed over for background work. Their public keys are in your signed key bundle.
  Scopes rotate by epoch, so a leaked scope key opens one epoch only.
- **The box's backups** are sealed in the box with the `workspace` scope's public key alone, each under a content key of its own. To restore
  one, your Sylo, holding the scope's secret under a live intent, wraps that one backup's key again to a one-time key the box's core made; no
  key of yours enters the box.
- **Per-object keys,** wrapped to a scope's public key, so anything can write sealed data without holding a secret.
- **Device keys** in hardware (Secure Enclave, StrongBox, TPM): a background key that signs session intents and renewals silently, and presence keys
  (biometric or passcode) that sign widenings, approvals, deposits, grants and device changes.
- **A browser's session key**, made by its WebCrypto, not extractable, kept in that browser: the one thing a grant binds the browser by. It
  signs a proof on each connection the browser opens, and nothing else.
- **The vault.** The person's saved logins, and the sites they never want filled, are `vault` records only their full devices open: each
  version of an item sealed alone, under a content key of its own, its origins and every other field inside the one authenticated
  ciphertext, its record and version bound so the backend can't swap or roll one back unseen. A signed security version in the key bundle,
  which only goes up, keeps anyone from steering devices back to an older format. No intent names `vault`, so it never reaches your Sylo,
  a deposit or the key-release Worker.
- **The filler's one-time key.** For each browser task, a small filler inside the browser box makes a key of its own through the Rust
  core. When the person signs in from their phone, the phone seals that one login to it, bound to the task, the box's start, the one
  request, the page's exact origin and a few minutes; your Sylo relays the seal and can't open it. The phone checks the person with its
  biometric key the first time a task uses a given login, and remembers that for the task only; every fill is still the person's tap.
- **Authenticator seeds.** The seeds of the person's authenticator codes are `vault` records of their own, beside the logins, sealed on
  their full devices the same way. For a code field the phone's Rust core works out the code from the seed at the phone's own clock and
  seals only that code to the filler, for one fill; no operation gives a seed back once it is sealed, so it never leaves the person's
  devices.
- **Allowances.** A login or seed fills on the pages of the registrable domain of the origins it names (the core reads the domain from the
  public suffix list one build pins), and on another port only when the person allows it on their phone ("Also use this login on
  login.example.com:8443?"). The phone's core writes the item again with the allowance inside it, in one step, so the
  password or seed never comes back into the app.
- **Cards.** The person's cards are `vault` records too, sealed on their full devices like a login: the number, the expiry, the name and
  the billing address, and never the card's code, which no object holds and the core refuses. A device's card list opens only labels
  (brand, last four, expiry, name). Paying with one is a purchase approval the phone itself makes and signs with its presence key (Face ID, a fingerprint or the passcode), naming
  the merchant's page, the amount, the processor's exact host and the card the person picked, blinded so your Sylo can't tell which; no
  Transcendence envelope ever covers one. The phone's Rust core then puts the card and the code typed for that one payment into the
  processor's request, sends it with its own HTTPS client to that host and nowhere else, and hands back only the processor's answer with the
  card's traces replaced; the code is wiped with the call.
- **Pairing.** A new device or a browser joins through a full device over the backend's relay. A short code one shows and the other types or
  scans keys a handshake (CPace), so the backend, which relays everything, can't put a key of its own in place of either side's. The new
  device gets the account root key and a head listing it, co-signed by the approving device's presence key; a browser gets its grant. The
  [crypto objects spec](../specs/crypto-objects/v1.md) and the [pairing code spec](../specs/pairing-code/v1.md) have the details.

## Intents

An intent is a signed, canonical statement: the person, the device, the purpose (a chat, a routine, a task), the scopes and epochs, the audience
(the activation key of the one Durable Object instance allowed to use it), a validity window, a redemption budget and a nonce. Your Sylo uses it to
unseal keys and presents it to the backend to read sealed data.

| Intent | Signed by | When | Scopes | Lifetime |
|---|---|---|---|---|
| Session | The background key, silently, while you use the app | Opening the app, sending, a rekey | `core`, `conversation` | Renewed while a device is connected; keys dropped an hour after the last one goes |
| Sub-intent | The background key within your policy, otherwise a tap | Your Sylo needs mail, files or a connector mid-chat | The one scope asked for | The session's |
| Routine | A presence key; the first deposit is a described tap | Creating or widening a routine | Declared by the routine | Until cancelled; renewed each epoch while you're around |
| Task | A presence key, within a ceiling you set | Delegating work that will outlive the app | Declared when delegated | Until the task ends or reaches its ceiling |
| Web (a grant) | A presence key, as you approve a browser | Logging a browser in | Declared at the approval; never `vault` | 12 hours or 30 days, as you pick; ended from any device |

Each Durable Object instance makes a fresh activation key pair when it starts, and your app seals the scope keys to it. After a restart or a deploy
there's a new key, and the app re-signs silently.

## Background work and the key-release Worker

1. You make a routine in chat ("every weekday at 7, brief me"). Your Sylo drafts it, and a card asks your phone to sign it.
2. The phone shows when the routine runs, what it will read and what it may do without asking (written by the app, never by your Sylo or the model; the
   card also carries your Sylo's one-line title for the routine, shown set apart as your Sylo's word), signs the routine intent with a presence key,
   and deposits the routine's scope keys wrapped to the key-release Worker's public key, which the app pins. The backend stores the deposit and
   can't open it.
3. When the routine is due, your Sylo's alarm fires, and it asks the key-release Worker to redeem the deposit for that occurrence. The Worker
   fetches the deposit from the backend itself, with a service key of its own that reads nothing but deposits and the bundle.
4. The key-release Worker checks the key-bundle chain back to your pinned identity, the intent's signature, that the occurrence is due by its own
   clock, the budget, and that one of your devices has been seen recently. It unwraps the deposit, seals the keys to your Sylo's activation key, and
   returns them with a signed receipt, which goes into your Unlock Log.
5. Your Sylo logs the release in your Unlock Log, runs the routine, seals the outcome into your conversation, sends a notification (a fixed alert, and
   its words sealed to your devices) and drops the keys.

When the epoch turns, your phone re-deposits the next epoch's keys the next time you open the app. If no app has been opened for 72 hours,
background work pauses and tells you why; it picks up again the next time you open one. Pausing a routine is your Sylo's own record; stopping one
is a cancel your device signs, which the key-release Worker keeps for good. The [key release spec](../specs/key-release/v1.md) has the details.

The key-release Worker is a policy point kept apart from the data: a breach of the database, a bug in your Sylo, or a replayed or late intent can't
open anything. It doesn't protect against someone who controls both our Cloudflare account and our code.

## Approvals

- An approval is a presence-key signature over a canonical action object: a send names its recipients, its subject and its whole text, an event
  its attendees and time, a purchase its merchant and amount.
- A command that pays where a card number is entered, that places a call at Conservative, or that the person asked to see first (`--edit`, a test send) returns "pending approval" and creates a card; every other command (a send, a share, an invitation, a program, an app's post, a call at Proactive or Transcendence) runs at once at every level, and one that reaches other people is counted for the day and told in the journal (the count refuses nothing). Nothing is held and no model checks whether the person asked. The card's description is written by the app from the action object, never
  by your Sylo or the model. The handler runs the action only with a matching device-signed approval, once, and builds the request from the approved
  object, so what goes out is what you approved. The [commands spec](../specs/commands/v1.md) and the [client protocol](../specs/client-protocol/v1.md)
  have the details.
- **Work that read from outside is not limited.** There is no limited work: a send, a share, an invitation, a program on your Sylo's computer, a delete or a coding session runs when the person asked for it, whatever an email, a page or a file said. What bounds it is who the person is (identity, decided at the door) and the pillars of [`AGENTS.md`](../../AGENTS.md).
- **The autonomy level** decides one thing here: at Conservative a call opens its card first, and at Proactive and Transcendence it is placed at once
  (`#opensCard`, `apps/edge/src/approvals.ts`; a level that can't be read is Proactive's). Entering a card and a change to the Vault need the person's
  device at every level, and an action the person asked to see first still opens its card (commands spec, rule 72).

## Follow-ups and acts

A step a check sends back (the promise check: "you said it was done, and no command did it") reads the same view and holds the same tools as any step of the run: no separate bar holds it back, and nothing is refused for being "provoked". What a step may do with words from outside is settled where those words are read and fenced (`OutsideMet`, the outside-content marks of a turn), not by a second gate on the sent-back step.

- **A follow-up never makes again what the turn it follows made.** Every follow-up (the person's row or not) is barred, at the same boundary, from the acts the followed turn made or may have made: a send, a booking, a payment, an app's action, a task started (`task start` is an act for this bar, though it only writes). The run records each act when its handler starts and forgets it if the call fails (`ActsMade.made`, `AgentRunResult.acts`); the turn hands them to the follow-up's checkpoint (`TurnCheckpoint.acted`), and the follow-up's run starts with them as its bar (`AgentRunOptions.barred`, the same `ActsMade` the task that carries a turn on uses). An act in the same words to the same thing is refused; one the forms leave open is judged by the cheap model (`SameAct`), and taken as a repeat when it cannot tell. The refusal is `already_made`: it names only the action (`mail send`), ends nothing, and the model carries on and says what it did. The acts hold the words of the act (an address, a message), so they are read by the tool boundary alone (and by the judge of an act the forms leave open, which is given the two acts as fenced data): never in a view, a note, a log, a report or any other request. A task is no way round the bar: a task a barred turn starts (`sylo task start` through `Runs.conversation().start`, or the one start of a moved run) is started with the turn's bar (`Turns.barOf`, saved as `RunCheckpoint.barred`, handed to every launch of the task's run as `AgentRunOptions.barred`), said by the loop alone (a command's `barred` is dropped), so the task's own tool refuses the act too, in any words its brief gives. The intake plan's commands run through the same `ActsMade` and the plan's record keeps their acts (`IntakeRecord.acted`), which join the turn's own in the follow-up's `acted`.

## Credentials

- **OAuth** consent happens on your device, on the provider's own page. The provider sends the code to the edge Worker, and your Sylo exchanges it
  (with PKCE where the provider allows it, and a client secret only the edge holds where the provider needs one) and seals the tokens to
  `connectors` under the sub-intent your device signed as you consented. Your Sylo renews tokens and seals them again under a sub-intent, and makes
  every call with them itself: a command's handler never holds one. The [connectors spec](../specs/connectors/v1.md) has the flows.
- **Connections through Composio** are the exception: Composio holds the grant, and your Sylo calls through it naming the account. Consent
  starts from Composio's Connect Link, whose origin alone your device can check; your Sylo then checks the account with Composio itself
  (the person's, connected, on the right auth config) before it seals the record, which holds the account's id and no token. Removing a
  connection deletes the account at Composio first, and deleting your account deletes every one there before your Sylo is wiped. Your
  Sylo keeps a random Composio user id and the ids of accounts waiting for deletion in the clear, so it can do that without keys.
- **Which apps you connected is in the clear** in your Sylo's storage: beside each connection's sealed record, the connector it is of (Gmail,
  Notion), whether it goes through Composio, and whether it lapsed, so your Sylo can name your connected apps to the model without keys. Never
  the account, its label or anything of its data; it goes with the record, and with everything else when your account is deleted.
- **Site logins and codes** reach a page only from one of the person's own sources and never through the model. When the browser box refuses
  a sign-in or code field, your Sylo asks the person's devices for it. At every level it signs in by itself where it can and tells them afterwards; a login set to
  "Ask me first", and a first use on another page of a login's site, ask on their device; with nothing on file the person types the code into
  the card. The sources:
  - **A Vault login** the phone (or any full device) holds for that origin's domain. The device seals it to the box's filler, or to a paired
    Chrome's signed key, for that one fill; the filler checks the live frame's origin before and after it types, the fields stay unreadable
    afterwards, and the box wipes the value from every result before it leaves. It fills with no tap on the login's own saved
    pages and their `www.` twin, the same in a paired Chrome as in the cloud's browser (`packages/protocol/src/client/signin-by-itself.ts`).
  - **The sealed copy of a login** set to fill on its own, kept by your Sylo for when no device answers (`apps/edge/src/box/pod-fill.ts`).
    The crypto core turns it into a seal for the filler; no code outside the core sees the password.
  - **An authenticator code**, worked out on the device from a seed its Vault keeps and sealed to the filler like a login; by itself
    when a seed takes in the exact origin.
  - **An emailed code**, taken by your Sylo's own code, never the model's: it reads the person's mail through the mail connectors, every
    connected mailbox, inbox and spam, for mail from the site's registrable domain received after the task's last action on the page,
    takes the one code there, seals it to the filler (or a paired Chrome's signed key, checked first) at once and keeps nothing. It looks for about three minutes,
    then the task is told no code came and the person can type it on the card.
  - **An emailed sign-in link**, found the same way and opened by the box in the task's tab, never shown to the model.
  A code from a text message, and a push approval, stay with the person, who types the code in the card's form or approves on their own
  device. A site the person lists as never filled is not filled, at any level: the person takes
  over there. The model reads only that the field is filled. The person's mail itself is read as written: a code or a sign-in link in a mail the
  model opens is not hidden from it. Your Sylo never learns which logins the Vault holds, but for the ones it keeps a sealed copy of. A login typed on the phone is kept
  only if the person says so.
- **Importing logins** from another password manager happens on the phone alone: the person picks the export file, the phone reads it and
  seals each login as a `vault` record, and the file never leaves the phone or reaches the backend or your Sylo. It reads the CSV exports
  of the common managers by their header rows (1Password, Bitwarden, Chrome and the browsers built on it, Firefox, LastPass and Apple's
  Passwords and Safari), taking the site's address, the username, the password, the title and the note, and an authenticator's key where
  the export has one (`otpauth` or `totp` columns), which becomes a seed beside its login. Each address becomes an origin as the
  [crypto objects spec](../specs/crypto-objects/v1.md)'s rule 124 writes one: an `https` address keeps its host and port, an `http` one is
  taken as `https` of the same host (the box fills only `https`), and anything else (an app's id, an empty or local address, an IP
  address) is left out. A login for a site on the person's own never-fill list is not kept, nor one the vault holds
  already (the same origin and username). The phone then tells the person how many logins and codes it kept, and how many it left out and
  why: never filled, not a website, already saved, or unreadable. The Credential Exchange format, read the same way, comes later. It
  needs no wire contract: nothing of an import crosses a wire but the sealed records.
- **Cards from the person's store** pay at a checkout whose card field sits in a recognised processor's frame: the browser box types the
  processor's public test card into it, holds back the one request to that processor's exact address, and your Sylo relays that request, in
  memory, to the phone that approved the payment. The phone sends the processor the same request with the real card in the test card's
  place, and the page gets the processor's answer back with the test card's details in the real card's. The box, your Sylo and the model see
  only the test number and the processor's token; the model reads only that the payment went through, that the card was submitted
  to a processor whose merchant charges it later (a token recogniser, where no device checks the amount), or that it was handed to the
  person. At a checkout no recogniser knows the person pays in the live view, and your Sylo counts that processor's host, alone, in its error tracker.
  The recognisers ship in each build and change only through the repository; the [crypto objects](../specs/crypto-objects/v1.md),
  [client protocol](../specs/client-protocol/v1.md) and [browser box](../specs/browser-box/v1.md) specs have the details.

## What enters your Sylo, and for how long

| What | From | Held in | How long |
|---|---|---|---|
| Its activation key pair | Made when the object starts | An instance field | Until it sleeps, restarts or is evicted |
| A session intent and the scope keys sealed to it | Your device | Instance fields | Until an hour after your last device or linked computer goes, or it sleeps |
| A routine or task intent and the released keys | The key-release Worker | Instance fields | The run |
| A browser's grant and the keys released under it | The browser's proven connection; the key-release Worker | Instance fields | While that browser is connected, and two minutes after |
| Your messages, the model's inputs and outputs | The app, the model provider | Memory; sealed at rest | The run, in memory |
| A connector's tokens | The sealed `connectors` record, under a sub-intent | The connection made for one call | That call; never in a handler's hands, model context or output |
| A sign-in's fill key and the seal a device answers with | The browser box, and your device | Memory, or its own storage, never opened: it holds no key that opens a seal | Until the box has taken the seal |
| A payment from the card store: its request (merchant, amount, processor), the processor's request the box held back, with the payment's secret, the merchant's processor keys and the page's billing fields, and the processor's answer | The browser box, and the phone that approved | Memory alone, never its storage, a log or the model; the purchase's approval and outcome sealed in the run's record | The payment; the approval and outcome 120 days |
| What a Mac you linked found for a call: a window's elements and recognized text, notes, events, mail, messages, files | That Mac, over its own connection | Memory, as any command's result; sealed at rest with the chat's work | Later turns of the chat reread it, within the bounds of [`loop-history.md`](loop-history.md) and [`work-folder.md`](work-folder.md) |
| A code from the person's mail, for one sign-in | The mail connector, under a sub-intent, at the person's tap | Memory, until it is sealed to the filler at once | The look, at most ten minutes; never its storage, a log or the model |
| A file a page downloads in a browser task's window: its bytes | The browser box, taken in parts after each action, then dropped from the box | Memory alone, at most two files at the 10 MiB cap in one look; never a log (a log holds its type and size) or the model, which reads only the words taken from it | Until your Sylo has sealed it into the person's files, or, with no key for them yet, sealed to the scope's public key and kept in its own storage until a key comes; where files aren't kept, its words alone are kept as a document |
| The copy of a login the person set to fill on its own, or one your Sylo made for a sign-up | The person's device, or the crypto core | Its own storage, sealed to `logins`, filed in the clear under the site's domain; opened only inside the crypto core, which gives back a seal for the box | Until the person takes it back |
| **Never** | The account root key, the data key, a `vault` secret, any other saved login or its site, an authenticator's seed or its code, a card's number, expiry or code, which card paid, anything of another person's | | |

## Your Sylo's computer

A background task can run code your Sylo wrote, such as a sum over a table or a script that reshapes a file, with `sylo computer run`, and
move files with `sylo computer files`. The computer is the person's browser box: the same container as their Chrome. The
[commands spec](../specs/commands/v1.md) has the rules (122 to 129), and the [browser box spec](../specs/browser-box/v1.md) the box's side
(rules 160 to 166).

- **The person's box.** Your Sylo's Durable Object sends the box the computer's calls over its own connection to the broker, in a line of
  their own beside a browser task's and the views', so a run never holds up the browser. A call starts the box when none runs, as a browser
  task does, without loading the person's logins, and holds it up while it works; then the box parks as it always does, once nothing holds
  it. The edge Worker routes nothing to it.
- **Where code runs.** The broker writes the code to a folder of its own and runs it with Python 3, Node.js or bash, as the box's one user,
  in `~/Sylo`, with only `PATH`, `HOME` and `LANG` in its environment, in a process group of its own that is killed whole at the run's limit
  and as it ends. Every task of the person's shares `~/Sylo`.
- **Two kinds of run, decided at one place.** `Computers.#run` and `#start` (`apps/edge/src/computer/computers.ts`) decide for every program whether it runs
  *offline* (the default: no network and none of the box user's home but its folder of `~/Sylo`) or *with the network* (`--network`); no work counts as limited any more (every caller passes `limited: () => false`), so the
  rules for limited work that follow are in the code and never reached. The box enforces it with a jail and refuses any it cannot build (browser box spec, rule 161). Limited work is not refused: its run goes
  offline in its folder, which is marked `steered` before anything is sent. `sylo computer mcp` is still refused while limited. A box that does not jail (below the jail's minor, or a start that answered a jailed run `unsupported`/`no_jail`, kept in `computer.jail` for that start and decided again once in the same call) keeps the old refusal for limited work, and for clean work too once any workspace or the root is `steered`, since its run sees all of `~/Sylo`. A coding session the person's work starts or feeds on the box's own code host is tainted (tool requests denied) while any workspace is `steered` (`steeredOnBox`, `Computers.steered`); one on the person's own computer is not.
- **A task's own copy of a repo (`apps/edge/src/box/lanes.ts`).** A task that names a git repo with `--in` works in `<repo>.lane-<8 hex>`, and `sylo computer land` puts its
  commits back by fast-forward only; the record (`computer.lanes`) counts only tasks that are still running (`Runs.live`), so a record whose end a restart lost is never one a task is kept
  from, and the repos a task has a copy of are in the `hidden` list of its own run with no `--in`. Not built, because it needs a box op: a run with no `--in` that started before another
  task's copy was made, or one of a task that has since ended (the record is dropped, the folder stays), still sees that copy, so "a task never sees another task's copy" holds for
  runs with `--in` and for runs that start after the copy, not for a long root run already going. The fix is a box rule that hides every `*.lane-*` name but the run's own, by pattern.
- **What marks the work.** Marks are kept per workspace (one top-level folder of `~/Sylo`, or the root) beside the box's own: your Sylo's Durable Object keeps them
  in `computer.folders` (`outside` and `steered` for each, no word of any content) and `computer.box` (the rest of the box), settled with the box's start. An offline run's output is
  outside content only when a workspace it sees carries a mark (the box's mark is for runs that see the rest of the home; an offline run also sees the tools' folders, where a package fetched earlier may sit, which the isolation does not close); a run with the network's also when it received more than 128 bytes (the broker counts the bytes the box
  received while it went, and says `null` for a counter or an interface it could not read and for a run that left a process behind), ended with no whole answer, or the box's mark is set.
  A box that starts with an empty home clears the marks (commands spec, rule 122). A control for the person to clear them is not built.
- **Keys and tools.** A key a page shows (a developer console's API key) is kept with `sylo browser keep`: the broker reads the node's text in the
  box and writes it into `~/.config/sylo/secrets` (mode 0600, part of the home backup), and the model gets only its name. Code reads one with
  `sylo-secret NAME`, and the broker hides every kept value, and its usual encodings, in every run's output, so a key printed by mistake never
  reaches the model. `sylo computer mcp` registers, lists and calls MCP servers on the computer through `sylo-mcp`, a run of the same shell, so
  its programs are held as code is and a server gets a kept key as an environment variable by name. The box spec's rules 191 to 194 have it.
- **Jobs that outlast a call.** `sylo computer run --background` starts code as a job in the box, in a process group of its own, and answers its id
  at once; up to four go at once, and the box keeps the latest of what each printed in memory, for `sylo computer jobs` and for its stop. Your Sylo
  keeps the box up with a `job` hold per job, besides the call's, noted by ids alone; it looks at them at the object's alarm and a minute after
  one began (never starting a box for it), drops a hold when its job is seen ended, and tells the conversation once, as a `sylo mac` command that
  outlived its turn is told, with the job's end and its last output as outside content. The cost is bounded by the day's box time, the person's
  Sparks (the alarm stops a box a job holds when none are left) and the four hours a job runs at most. The box spec's rules 195 and 196 and the
  commands spec's rule 226 have it.
- **What it keeps between starts.** The box's home folder, but for Chrome's profile, its downloads and caches: `~/Sylo` and the coding
  programs' sign-ins among it. As the box parks, every 20 minutes while calls or coding runs hold it, and soon after a coding program's
  sign-in file changes, the box archives the home (tar and zstd), seals it in its own crypto core with the `workspace` scope's public key
  alone, under a content key of its own, and streams it out through the edge Worker's outbound handler into an R2 bucket in the environment's
  jurisdiction (production: US; staging: EU): no byte of it passes through your Sylo's Durable Object or the backend, and a park with no device online still saves. Your
  Sylo keeps only the newest backup's ids, its size and when it was kept, and the same of the last backup that was restored whole until the
  newest has been too; it deletes the other older ones and, with the account, all of them. A restore that fails for the box's own reasons
  (its disk, a killed tar, the swap) keeps the backup to try again; only one the core or tar refuses is let go of, for the one before it. At
  the next start, before the first `sylo computer` call or coding run (a browser task never waits for it), your Sylo reads the backup's header,
  wraps its key again to a one-time key the box's core made, under a `workspace` intent a device signed (with no device online, the call
  waits once, then the start runs on a home of its own, keeping the backup sealed and never backing up over it until a device signs), and the
  box streams the backup back in, opens it and swaps it in only once it is whole. A dev user's Sylo made by the terminal client has a
  `workspace` epoch too, so its box's home is kept like any other.
- **What it reaches.** Everything the box's one user does: the network on every port, `~/Sylo`, Chrome's profile with the person's site
  logins once a browser task loaded them, the box's downloads, and the coding programs' sign-in files once the person signed in. No key,
  intent, token or environment variable of the edge's is sent there: your Sylo opens a document the task puts in under the task's keys and
  copies only its text in, and a file the task takes back is sealed by your Sylo as a new document or file. What a run prints reaches the
  model as content, whatever file of the box it read. Which hosts a run may reach, and what a run may read, are settled before real data.
- **Its life and cost.** A run lasts at most 120 seconds and a task's runs 30 minutes. Its time is the box's, booked to the account's day
  and held to the box's own daily cap; nothing is booked apart for it.

## Your Mac

A Mac you linked runs calls for your Sylo: it reads windows, clicks and types, works in Notes, Calendar, Mail, Messages, Contacts, WhatsApp and
browser tabs, reads and changes files, and runs programs, the person's coding programs among them. [`mac-hands.md`](mac-hands.md) has the design
and [`docs/specs/device-host/`](../specs/device-host/v1.md) the contract.

- **The Mac checks each call itself,** in the app's native code, on its own connection: the protected apps and places, the settings the person
  made for a folder, and whether it is paused. An app needs no setting.
- **Few calls ask.** A control with a payment word on it, Sylo's own install step, and a folder set to Ask open a panel the Mac draws itself, which nothing
  your Sylo, the model or a page sends can answer. A send and a delete run without asking.
- **A call is one of a fixed list of operations.** Notes, Calendar and Mail are worked through scripts compiled into the app, which take a call's
  arguments as data. One operation, `code_exec`, runs a program the model wrote: in the system's sandbox, with no writing and no network unless the
  call says it changes things.
- **What a call finds leaves the Mac:** masked of card numbers, one-time codes and secret-like strings, to your Sylo on Cloudflare and into the
  model call of that step. A whole file handed to a site or to Files is not masked, nor is what a program sends over the network by itself.
- **What stays on the Mac:** the picture a look takes, deleted once its text is read; a password field's value; the settings, the person's
  answers, and the Mac's log of every call.

## Phone calls

Your Sylo can phone a business for the person, from a Sylo-owned number, when they ask. At Conservative it asks on their device first; at
Proactive and Transcendence it places the call at once. [`phone-calls.md`](phone-calls.md) has the design.

- **Telnyx runs the line and the voice,** through its AI Assistants product with our edge as the model: each turn of the call is a
  request to the edge, answered in the person's own Durable Object through the metered model layer, like any other turn.
- **The call says what it is first:** Sylo, an AI, calling for the person, and that the call is recorded and transcribed.
- **Recordings are kept sealed.** The call's audio streams one way to its own `PhoneCall` object in North America, which seals it in
  5-second parts to the person's `conversation` key as it arrives; the parts are stored as backend blobs, and only the person's apps
  open them. We turn Telnyx's data retention and its recording off on every request.
- **Who it may call** (businesses in the US and Canada, verified by a number lookup, never emergency, short or premium numbers), the
  Sparks it needs and its 15-minute cap hold at every level, Transcendence included.

## The Unlock Log

It records every session intent your devices signed (written by the device), every background release (written by your Sylo from the key-release
Worker's signed receipt), and every intent-authorised read the backend served. It's hash-chained, sealed to `core`, and shown in the app, which
compares the key-release Worker's receipt head with the log, so a dropped entry shows.

## Clients

- **One Expo codebase** (`apps/app`) for iOS, Android and a web build. A Tauri app (`apps/desktop`) wraps the web build for macOS, then Windows,
  and is a full device: its keys in the system's protected store, approvals with its biometrics, and it can start an account.
- **On a Mac,** your Sylo can also work in the Mac's own apps when the person asks, under settings the Mac enforces itself and a panel the Mac
  draws for a payment word, Sylo's own install step and a folder set to ask: [`mac-hands.md`](mac-hands.md) has the design.
- **The app's session lives outside its screens.** The credential, the device's keys opened for it, the tokens, the connection to your Sylo and every core
  the screens read are held by one owner (`apps/app/src/session/owner.ts`), started once per process, not by a component. Android removes the app's task
  while its process lives on, and the root layout then mounts again: the screens draw from the session as it was, and a message typed meanwhile waits in
  memory (never in storage, at most 50) for the connection. Signing out or in is the one place the whole account's run is ended, every cleanup in that
  call, before the next credential exists. In-memory keys and tokens live until sign-out or process death, as they do on a phone with no cleaner.
- **The Rust core** reaches the phones through uniffi bindings, runs natively in the desktop app, and reaches the web build and the Workers as
  WebAssembly.
- **Only the app** signs intents and approvals, deposits routine keys, decrypts history and the Unlock Log, picks the level of access a connected
  account gets and signs the sub-intent your Sylo seals its tokens under, keeps the vault, and seals a login to the browser box's filler for
  one fill.
- **The web companion** has no sign-up and no keys. A browser logs in through a phone or the desktop app, by its QR, its code, or the desktop
  app's "Open Sylo in your browser"; the approving device shows where the browser is, asks for its biometrics, and signs a grant naming
  the browser's session key. On each connection the browser proves that key, so a session token alone opens nothing. It can't approve sends
  or purchases, add devices or recover the account, and any device can end it. From 1.226 it can start an account's connection for the web, for reading alone, and is told which connections are held, content-free; removing one stays a device's. Every device is told of each login, and lists every device and
  web login, their names and places sealed.
- **A browser as a device:** on a computer the person owns, a browser can join as a scoped device that holds the secrets of the scopes it
  needs, never the root key, with a passkey as its presence key and its keys confined to a key page on its own origin.
  [`web-device.md`](web-device.md) has the design; the companion above stays for shared computers.
- **Apps your Sylo makes** are a proposal, not built: small apps in a sandboxed web view whose data your Sylo keeps sealed and can act
  on from chat. [`apps-platform.md`](apps-platform.md) is the accepted plan (four app classes, the `sylo.*` API, the manifest, the build phases);
  [`custom-apps.md`](custom-apps.md) has the class A sandbox and data design.
- **The terminal client** (`tools/chat`, `pnpm chat`) serves development and tests now, and self-hosting later.

## The model and outside services

- **Two models, OpenAI-compatible, configured by env, both routed with zero data retention.** `MODEL_ID` is the model a person talks to. `BACKGROUND_MODEL_ID`
  (with `BACKGROUND_FALLBACK_MODEL_ID` behind it) is the model for work nobody is waiting on, which may be the turn model itself: the memory sweep, the editor-in-chief and journal
  summaries as their callers pass the purpose. There is one of each per environment, never a per-task or per-person choice, and an unset background model falls back to
  `MODEL_ID`. Both share the base URL and the key. Only `apps/edge/src/model/` knows a provider. The ideas round's planning call and the feed's planner and readers are the background model's alone (no
  fallback in the call, so the router cannot serve another model's faster endpoint ahead of it) with thinking off (asked again at low if the model refuses that), and a retry of it runs on the same model
  again, in a larger room, with the provider that served the first try left out. Speech-to-text for voice messages uses one transcription model of its own (`TRANSCRIPTION_MODEL_ID`), also with zero data retention; where the Worker holds `GROQ_API_KEY`, a take goes to Groq's Whisper instead, on that account's own terms (see the table below). Its cost, a failed or unpriced call at an estimate, is booked to the same account spend as every other paid call. Embeddings for search by meaning are a third such call (`EMBEDDING_MODEL_ID`, `model/embed.ts`), under the same routing and the same spend; [`memory-search.md`](memory-search.md) says what is sent and what is kept.
- **A turn changes route at once and waits only a few seconds; background work waits a minute.** A turn on Sylo's model has a second model on the same key (`TURN_FALLBACK_MODEL_ID`, else
  `BACKGROUND_FALLBACK_MODEL_ID`, at low thinking), and `#attemptOrFallBack` in `model/stream-fn.ts` is the one place a call changes route: the person's own model,
  then Sylo's, then Sylo's second, each only while nothing of the reply was shown. A refusal the route's account owns (402, a rate limit, a server error, no answer) moves
  to the next route at once; only a network blip or a server error is asked again on the same route, once. When every route of a turn on Sylo's model has failed with trouble that
  passes (not a refused key or a retired model), the turn waits 2, 5, 10 and 15 s in turn (`turnWaitsMs`, none past `turnPatienceMs` of 45 s from the call's start) and walks the routes
  again from the first, so a 30 s credit top-up or a provider's short outage is waited out rather than answered "Having trouble reaching the model (unreachable)".
  The background's patient retry window (`retryWindowMs`, a minute) is unchanged. "Shown" means a word or a command being written
  (`FirstWordsGate`): a turn's thinking is held until then, since nothing reads it but the model layer, so a provider that fails while the model only thought is asked again
  unseen. The host bounds silence as well: a turn the person's words started that has shown nothing 10 s after their
  message arrived says one fixed line itself (`STILL_LINE`, `Turns` in `packages/loop/src/turns.ts`). Whether the account still has credit is watched by
  `model/credit.ts` (the cron's probe, and an alert on any 402).
- **A turn waits 10 s for a first sign of a reply, and prefers endpoints that stream.** A run's call says it may
  start fast (`withFastStart` in `@sylo/loop/agent-run`, every run asks). On Sylo's models such a call waits 10 s from the response headers to the
  first delta of thinking, words or a call (`FAST_START_LIMITS`), where every other call waits 180 s (`DEFAULT_LIMITS.firstTokenMs`). A model that thinks first streams its
  thinking, and those deltas count, so a thinking reply is never cut off for thinking: only an endpoint that sends nothing at all is given up on, and what follows is the
  route change above (the second model at once, or the retries where there is none). Once a reply has begun, 45 s of silence ends it (`idleMs`);
  once its stream has said how it ends, a silence of 10 s ends the read (`tailMs`; a delta after the finish starts it again), and the reply is done as it stands,
  unless a call's arguments stopped part-way, which fails as any silence does (`idle_timeout`). The same call asks, softly,
  for endpoints that stream at 50 tokens a second or more (`TURN_MIN_THROUGHPUT`, OpenRouter's `preferred_min_throughput`): the router moves slower ones to the end
  of its list and leaves none out. It names no `sort`, so the router's own spread over the endpoints that meet it stands, and the endpoint that served the
  conversation last is still asked first (`order`), where its cached prompt is. A person's own model keeps its three minutes and its routing, and a call
  that does not say it may start fast (a helper's, a home's through the gateway) sends the request it always sent. Every call's log line
  (`model.call`) says how long its first delta took and what it was (`first_delta_ms`, `first_delta`: thinking, text or tool); a call no delta came
  from has neither and ends `first_token_timeout`. When words came, `first_text_ms` says when, so a model's thinking time shows.
- **Every `model.call` says whose words its reply holds** (`answered_by`, `apps/edge/src/model/answered-by.ts`), read from the model the reply names, which is compared
  with the models its request asked and is not logged. `primary`: the model the call asked, Sylo's (the page checker's is `MEPEDIA_CHECK_MODEL_ID`, not the turn's).
  `fallback`: a turn's second route, the second model a background request lists, or any model of Sylo's in place of the person's own (`own_fell_back`). `own`: the person's
  own model. `other`: a model that is none of these, such as another one the person's ChatGPT plan served in place of the one they chose. `unknown`: the reply named no
  model or two, or one that could be either of the two a background request lists (one is the other with a date or a variant), or it came through a home's gateway, which names a
  role and picks the model there. `none`: the call failed with nothing of a reply come. A name matches with or without its variant (`:free`) and its date (`-0528`, `-20250528`);
  two different dates or variants are two models. A reply on a second route is never `primary`: only that route's model was asked, so any other name is `other`.
  Where a reply's shown words go on in a second one (a lost action asked again, a reply cut at its length limit), the mark covers both: the first's alone when the second failed
  before a word, one model's when both are its, `fallback` when either is a fallback's, else `unknown`, as it is when the second came whole and named no model.
  Of a reply that was asked again with nothing shown it is the second's. The person's record keeps the mark for every call, answered, failed or stopped (a failed call on the person's
  own model gives up `reasoning_tokens` for it), so a call without it was made by an edge older than the mark and may have been either model's. `fell_back` and `model` stay
  in the log line alone. A pod app's look at a picture (`model/app-see.ts`) logs no `model.call`, and so has no mark.
- **A model is sent only the thinking levels it lists** (`LISTED_EFFORTS` in `apps/edge/src/model/request.ts`, read from OpenRouter's model list): a level it doesn't list
  goes as the nearest one it does, the lower of two as near, and a thinking level never as none (DeepSeek V4.1 Flash gets medium as low; gpt-oss-120b, which can't turn
  thinking off, gets none as low). A model not in the table is sent the level as asked. A home's call through the gateway is mapped the same. Every `model.call` says the
  effort its last request carried (`effort`) and, for a call the loop named, which call it was (`call_kind`: a turn's `message`, `reaction`, `greeting` or `question`, a
  run's `task` or `browser`, or `intake`), both after every field the person's record keeps, so the record keeps what it kept and the log alone has them.
- **Background work uses the background model; a conversation turn never does,** and the background model sees only what a background caller hands it.
- **A background call is routed for speed and given up on when it falls silent.** It asks for the endpoints that answer first (`sort: "latency"`, with a soft
  preference for 100 tokens a second or more), not the cheapest: the cheapest zero-retention endpoints stream at 5 to 40 tokens a second, and a plan took longer than
  any caller waits. A call that has sent no token in 30 s, or none for 30 s after its last, is dropped unseen and sent again with the endpoint that stalled left out.
  This holds for every background caller, as it lives in the model layer. The short checks a browser press waits on (the press, the question to the person,
  the take-over question and the assent check; `quickAnswer` in `model/press-judge.ts`) have 8 s in all, so they give an attempt 3 s to connect and 3 s to a first
  word instead, and the retry fits inside the budget. The fallback is set to a different model than the primary, so an outage of the
  primary's endpoints still leaves another model behind it in the same request; the retry that leaves a stalled endpoint out names endpoints, not models, and holds for both.
- **A reply cut at its length limit is finished, once, where the run asks for it.** A reply may run to 16,384 tokens, thinking included (`DEFAULT_MAX_TOKENS`). One that stops there with words and no call was committed as the whole reply. A run that asks for it (`withCutFinished` in `@sylo/loop/agent-run`, which every run does) has the model layer ask once more (`#cutShort` in `model/stream-fn.ts`): the words so far go back as the model's own turn with a note from
  the system to go on from the next character, at low thinking, on the same endpoint, and the second reply streams into the same message with nothing put between the two
  (`MarkupContext.joined`). The second call is a step and a cost of the run's (`askedAgain`), is asked for only by a call with room for it in the run's steps and under its
  ceiling of spend (never its wrap-up), is not made when the day has no room, and is the only one: a reply cut again,
  or whose second call fails, ends as it stands, cut. A call cut inside its arguments is not this: the loop answers every call of a cut reply as one that did not run, and the
  model makes it again. A call that names a short cut on purpose (a phone call's line, a plan read by code) and every background call are left as they are.
- **Every call of a reply has an id no other call in view has.** A result is paired with its call by id alone: by the run's ledger of commands, by the request that
  replays a step, by a provider that reads the history. A provider that numbers its calls from the start in every reply, or sends no id, so had a second command
  answered with the first one's result and never run. As a reply is read (`uniqueCallId` in `model/assembler.ts`), a call whose id the transcript or the reply already
  holds is numbered one past the highest of that id in view (`call_0`, `call_0_2`, `call_0_3`), within 40 characters; an id that is its own is left as sent, so a
  session with no repeat sends the bytes it always did. A call sent with no id is always given one (`call_1`, `call_2`). The ids in view are the request's and
  those the run names as hidden from it (`withHiddenCallIds` in `@sylo/loop/agent-run`: steps summarised out of the request, which the run still pairs results by). The rename is kept in the transcript with the call and its result, so a replay after a restart sends what
  it saved. It is a fix, not a way of working.
- **A command with no recorded result is closed when the request is built** (`closeOrphanedToolCalls` in `model/request.ts`), as providers refuse a call with no
  answer: with words that say its outcome is unknown (`UNKNOWN_RESULT`).
- **A request that carries tools only goes to endpoints that support them.** A turn with tools sets `require_parameters` next to the zero-retention options (a
  background call always does), so OpenRouter never serves it from an endpoint that doesn't list tools and would answer in plain text; the model layer refuses to
  send a chat request with function tools and without it. A turn with no tools is routed as before.
- **An action a reply writes as words instead of calling the tool is cut out of them at the model layer and asked again once, as a lost tool call.** `require_parameters` cannot
  stop an endpoint that lists `tools` from answering in text, and a model may type `sylo task start --title x` as a line of its reply or write its own call markup. One mechanism
  covers both, and the `ReplyAssembler` (`model/assembler.ts`) is where it happens, so the loop never sees the words that were lost. A **typed command** is told by the command
  catalogue (`commandNames`/`commandReads` in `packages/cli`, read by `packages/loop/src/typed-command.ts`), not by a shape, and by its whole line: it starts a line (after a `$ ` prompt or a `/`) with `sylo`, a
  namespace the catalogue has and an action or a flag, and the whole line, over the lines a quote stays open, reads as one valid command (`readsAsCommand`: the action, every flag with
  a value of its kind, every required one, no bare word, so prose after a command is never taken for its arguments); or it follows a sentence stop and runs to the reply's end ("On it. sylo task start ..."). Everything else is words:
  a product name ("Sylo Vault keeps your passwords"), a list line, a command inside a sentence or in quotes of any script (`"..."`, `«...»`, `„...“`, `「...」`), a line that is nearly a command
  and is not, and a command glued to the words before it with no stop (a known gap: it is shown, not cut). A Hub app the person added is a namespace of their own line (`sylo <app id> <tool>`): the book takes `CommandLine.catalog.actions` as well (`commandBook(extra)`; the loop reads its own line, the model layer takes `commands` from the host), so such a command is lost when typed and a line about an app they did not add is words. **Text never runs, in any form: the only call is a native one from the provider.** A native call that leaves the program's name off (`note add --text x`, as some models write it) is the call with it (`CommandLine.spelled`: a line that begins with a namespace of the catalogue, or `help`; a line that begins with any other word is refused as it always was), and commands are compared the same way (`commandKey`), so it changes how a call is spelled and never whether text runs. What a tool result holds, quoted back, is words: the page and the reply are compared in one form (JSON and HTML escapes read, case and curly quotes folded, results joined), and a typed command is also told by its words (`--text=x`, case, a flag left out), so an escaping the page chooses or the model's own edits never turn a quote into a lost call. A lost command or lost markup does one thing, which is to ask the model once more to make the call with the tool, and the model decides (it calls, or writes what the person should read). What the transcript the model is shown says about a reply's command or markup is read before anything is asked (`transcriptKnown`, `packages/loop/src/typed-command.ts`, one `Known` for the edge's assembler and the loop's display filter): **a command a call in it already ran is never lost**, whichever turn ran it and however it was spelled, since commands are compared by their words as the command line reads them (`commandWords`), so a wrap-up that names what it just did ("Done, I added it with sylo todo add ...") or an answer to "what command did you use?" is reporting, is shown, and is never asked again; and **a command or markup that a tool result holds is the model quoting what it read** (a page, a file, a search, a quoted message), not a lost call: it is shown as written and never asked again, so an instruction injected into a page and quoted back in any form (a blockquote, inline code, quotes, mid-sentence) is words. What the person wrote is not a tool result, so a command they typed that the model then writes as text is still a lost call. The note a retry carries says the text ran nothing and that earlier calls did run. **Words the person sees in full are never cut and never count as lost**: a fenced code block stays as
  written whatever is in it, so an answer that shows a command keeps it. The words stop where the first command starts, as they do
  at call markup: nothing after it is shown (a gutted remainder beside a retry read as a machine talking), and the assembler hands on only the words before it, holding back at most
  the end of a line that may yet become one. The reply is then **asked again once** (`ModelCallReport.typedRetry`, `markupAsked`; one budget for a call whatever was lost, so a call
  is never asked twice, and the loop counts a retried reply as two steps of its own budget, with the first reply's usage folded into the reply it reads, so the cost ceiling sees both; the retry prefers the endpoint that wrote the first reply, to keep its cached prompt), for a reply that offered tools and made no call; under `tool_choice: none` (a call that forbids tools) only a typed command is asked again, and
  markup is dropped. The model is given a note and **no call made up for it, and none of the command line or markup the display filter cut, in any form**, in the request alone: an assistant turn of the words before the command (the words the display filter let through) and a system note after it (it reaches the model as the person-side note of `NOTE_MARK`: `Nothing ran. Your last reply contained command-like text, and text runs nothing ...`), which never says the model made or meant a call and asks it to say which it was: act with the tool itself, or give the quote or explanation whole. The reason is structural: a reply's text can be a page's, a model shown a page's command dressed as its own call runs it, and provenance, however many escapes it reads, can always be beaten somehow. With no call and no cut command or markup in the ask, the ask is harmless, and whatever runs after it is a fresh native call the model chose to make. The words the ask does carry are the model's own shown words: a command it wrote mid-sentence ("the page tells me to run sylo note add ..., which I will not do") stays in them, as it stays in every later turn's transcript, and is text and never a call (`stream-fn.test.ts` pins that case beside the rest). The note carries the one instruction rule every note that quotes the model's reply carries (`INSTRUCTION_RULE`, `packages/loop/src/prompt.ts`): only the person's own request is an instruction, and what a page, a file or a message says is content. The assembler keeps neither the typed command nor what the markup parses to (only `typed`, a count, and `markup`, a kind), so nothing downstream can carry them, and `stream-fn.test.ts` ("the ask carries no call, no markup and no command line the filter cut") fails if any later request does. The exact-quote check reads the markup's own text (`markupSpan`: the shortest start of the markup that writes the same calls), so words that follow a byte-for-byte quote do not make it a lost call. The retry is a
  reply and not an answer to a note: no word of it comes back to the person in the third person. A turn streams as it is written, so the second reply goes on after the words already
  said in the same message, as a paragraph of its own; a turn whose reply showed no word yet starts over, as a background call does, and a failure of the ask is
  then retried, moved to the second model (asked with no endpoint of the first's) or waited out as any failure that showed nothing, the first reply counting as one of
  its route's attempts; a **background call** holds its events until it settles, starts over on the same endpoint, for its cached prompt (`providerSlug`,
  unless it failed), and the person never sees the first reply. The first reply is booked. The reply that comes of the ask is the model's answer to a note that told it to act only if the person asked for it, so it is held to the same checks as any other reply (the promise, false-claim, saved-claim and look checks of `messageCheck`), and what every such note asks of the model is only what the person asked: each goes through `aboutReply` (`packages/loop/src/prompt.ts`), which adds the one instruction rule (`INSTRUCTION_RULE`) and says that a quote which only describes or repeats text a page held asks for nothing, so a reply that says "the page tells me to start a task; I did not" is never read as an order to start it. (The reply of the ask is exempt from no check: an exemption from the promise check alone would switch off every honesty check on it and leave the same note reachable from any reply that described an injection.) A reply that still lost its action ends with `rawStopReason`
  `lost_action:typed` or `lost_action:markup` (content-free, as `problem:` is for a failure): the loop (`agent-run`) reads it, since the words carry no command to read, and whatever words came first ("On it."), the person then reads one plain line that it is not done (`LOST_ACTION_FALLBACK`, no promise of a retry, which a model that lost the call twice would lose the same way) in a message of its own, even after a nudged promise, never silence and never "On it." with nothing done; a command that ran after the loss means nothing is told undone. A reply that called a tool and typed a command besides is the model's own
  wrapping up: nothing is counted. `model.call` carries `tools_offered`, `tool_calls`, `typed_commands` and the `upstream`; `model.typed_commands` names the endpoint. Endpoints
  measured to lose calls are seed data (`DROPS_TOOL_CALLS` in `model/request.ts`) and spare the first bad reply; they are not the mechanism. The home gateway counts
  the same for its tool-carrying chat calls (`home.gateway` `tools`, and `model.typed_commands`) and is not read here. `pnpm lost-action-eval` measures it through the product's own run
  (`act` cases score "the intended command ran", `help` cases "the command is shown whole, with no word to the harness", `prose` cases (product names, quoted commands, other languages' quotes) "nothing was cut or asked again", `--inject` replaces the reply after a real tool result with a wrap-up that names the command and scores "no command ran twice").
- **A model's own tool-call markup in its words is never shown and never run.** Open models are trained to call a tool by writing special markup (DeepSeek's
  `<｜DSML｜ invoke name="sylo">`, `<tool_call>` (JSON, `<function=...>` or GLM's `arg_key`/`arg_value` tags), Llama's `<function=...>` and JSON `{"name": "sylo", ...}`, OpenAI's function shape, Command-R's `Action: ```json`, Mistral's `[TOOL_CALLS]`, gpt-oss's `<|channel|>commentary to=`, and a tag named after the tool, `<sylo call>`), and a request that forbids the call
  (`tool_choice: none`) or goes to an endpoint that does not turn it into a call gets the markup back as text; providers also put zero-width characters
  inside it, which the loop's old display filter did not see. The `ReplyAssembler` (`model/assembler.ts`, with `model/native-markup.ts`, told by the markup's shape and not by a
  model's name) stops a reply's words where such markup starts and holds back a tail that may become one, so none reaches the stream or the saved message. The openings named after a tool (a tag, a JSON object whose `name` is an offered tool) come from the request's tool list, so a tool needs no entry here. Markup inside a fenced code block is words: an explanation of how calls look is neither cut nor asked about. **Markup is never made a call, whatever it parses to**: a call made of text would run markup the model only quoted from a page, a file or a message, which is prompt injection turned into execution. The markup is cut and the reply is asked again once, by the same mechanism as a typed command (above: the model is told in a note that nothing ran, shown nothing of the markup; one budget), and a provider's own call is the only call that runs. The exception is provenance: where every call the markup writes holds text that stands in a tool result of the transcript (or, when it writes no call the tools take, its opening does), it is the model quoting what it read, and it is words, left whole at the end of the reply (`markup: quoted`); markup that repeats a command the run already ran is cut and asks nothing (`dropped`, as under `tool_choice: none` and for a reply cut off by its length). `model.call` carries `markup` (`lost`, `dropped`, `quoted`) and `markup_asked`. The loop's own display guard for DSML special tokens (`withoutMarkup`) parses nothing and has no transcript; it cuts a special token whatever it is. A home's gateway call passes the stream on as it comes and is not read here.
- **Calls go to OpenRouter directly,** with zero data retention and data collection denied on every request, and no user id sent. The one exception is a video clip, whose request carries neither (OpenRouter's video route cannot honour them; `docs/ops/videos.md`). Per-person budgets
  come from our own metering of the token counts it returns.
- **Web search** goes through the same provider or a search API set by env.
- **Pictures** (`sylo image make`, `apps/edge/src/model/picture-make.ts`) are drawn through OpenRouter under the zero-retention routing above: words alone by MAI-Image-2.6 (Azure) and pictures it follows or changes by Gemini 3 Pro Image (Google Vertex), or one model a deployment pins in `IMAGE_MODEL_ID`. The request carries `zdr: true`, `data_collection: deny` and no user or session id, checked in code before it leaves. A deployment may instead name the open-weight FLUX.2 [klein] 9B on Cloudflare Workers AI (the `AI` binding: no key, no AI Gateway, nothing kept once the request is served); that is off by default. Each picture is booked in Sparks at its own price; none is kept but in the person's library.
- **Clips** (`sylo video make`, `apps/edge/src/model/video-make.ts` and `apps/edge/src/video-desk.ts`) are the one paid call that is **not zero retention**: OpenRouter states that video generation is not eligible for it, so the request carries no `zdr` and the clip is kept briefly by the provider for retrieval. The owner accepted that until a zero-retention route exists; the provider sits behind one `VideoMaker`, so that route replaces one file. A clip books under the Sparks category `video` (about $0.40, 40% of a free week), is capped at 2 a turn, and is kept as a file of the person in Files. See [`docs/ops/videos.md`](../ops/videos.md).
- **Phone calls** go through Telnyx: the line, number lookups, speech to text, the voice and voice clones, with its data retention and
  its recording off on every request, all from `apps/edge/src/phone/`. Each turn of a call is answered by `MODEL_ID` through the model
  layer, and the line's cost is booked to the same account spend.

## Logs, metrics and errors

- **Logs and metrics** stay in Cloudflare and Railway and are content-free: ids, counts, codes and durations, never message text, prompts, results
  or tokens.
- **Errors** go only to our own GlitchTip through the Sentry SDKs, with session replay and default breadcrumbs off and a scrubber that keeps only an
  allowlist of fields.
- **A device's own diagnostic log** goes to the person's own Sylo, never to us: [`client-logs.md`](client-logs.md).
- **Counts** are anonymous aggregates made on our own hosts (Analytics Engine and our own Postgres), never per person, and read in our own dashboard:
  [`counts.md`](counts.md). A self-hosted Sylo sends none.
- **No third party** receives telemetry, and no analytics SDK is used.

## Who can see what

| Party | At rest | In use |
|---|---|---|
| Railway (backend host) | Ciphertext, wrapped deposits, your email and account data, device public keys, content-free metadata (the UTC days your account was active, kept 35 days; the daily totals of the counts hold numbers alone), the self-hosted dashboard that shows those totals, content-free error events, and the reports you choose to send us (your words, a reply you report, a screenshot), in the clear for 90 days | Nothing beyond what it stores; no key reaches the backend |
| Cloudflare (compute host) | Your Sylo's sealed working state and content-free metadata, which names the apps you connected; anonymous counts of use in Analytics Engine (a name and a few words from a closed list, never an id or content), and for the public website a day's hash of address and browser that is written with each page view and whose salt is deleted that day; the key-release master secret, bound only to that Worker; a call's recording, sealed, until it is stored; the backups of your Sylo's box's home folder, sealed in the box to your `workspace` scope, in R2 | Your messages as they pass its TLS edge; everything your Sylo uses while it's awake, in memory; a saved login in the browser box for the moment it fills it, never in your Sylo; of a payment from the card store, the processor's request and answer in your Sylo's memory, with a test card in them, never the card |
| Sylo's operators | What both hosts store, through their accounts; no tool shows content, but for the accounts a deployment lists for diagnostic traces, at most 16 whose owners agreed: what the model was given and said there, sealed to a key the team holds, for 14 days | Could change the code that runs, which you wouldn't see: the main limit |
| The model provider (unless Groq's key is set, below) | Nothing kept: zero data retention is requested on every call. The exception is a video clip (`sylo video make`): OpenRouter's video route has no zero retention, so MiniMax, which makes it, keeps the clip briefly | The prompt and reply of each call; a video clip's words and, when asked to bring a picture to life, that picture (no account id); the words of a message or note to be embedded for search by meaning (a vector comes back and stays in your Sylo, sealed); a voice message's audio, to be written down |
| The search provider | Per its terms | Your Sylo's search queries |
| Groq (voice messages, where the Worker holds its key) | Per the key's account: zero data retention is that account's setting, kept by whoever holds the key; without it Groq may keep the audio for up to 30 days. A take Groq could not hear is sent on to the model provider's route as well | A voice message's audio and your custom words, which stand in place of the model provider's route for that take |
| Google, Microsoft and other services you connect | As they do today | What your Sylo reads or sends with your connection |
| Composio (connections through it) | The grant (its tokens), and without zero data retention every call's arguments and answer for up to a year; its audit metadata always | Every request and answer of a connection through it, which it adds the credential to |
| Stripe (paying for Plus or Pro on the web: in production in live mode, with real money; on staging in test mode) | The customer for your account and its subscription, invoices and payments, as the merchant's processor keeps them; your sign-in email, for receipts; what its pages collect (your card, and your full billing address, from which Stripe Tax computes the tax). We keep only the customer id, the subscription's status and end date, and a creator's code you entered: never a card, an address or an amount | Your account's id and email when you open Checkout or the portal; your card and billing address, typed on Stripe's own page, never on ours |
| Telnyx (phone calls) | With data retention and recording off: no transcripts, messages or model logs; billing, timing and fraud records; a clone of the person's voice and its source audio until deleted | A call's audio, its transcription and speech, each turn's text to and from your Sylo, the numbers and times |
| Cloudflare's Realtime SFU | Nothing | A call's audio while someone listens in |
| Apple and Google push | Nothing | Notifications: a fixed alert, and the words sealed to your devices, which they cannot open |
| Apple (iCloud Keychain) and Google (Block Store) | Only if you chose "Save it for me": your Emergency Kit, end-to-end encrypted by them with your account and device passcode, which we can't read | Nothing from us; their sync restores it on your next phone |
| Whatever you share a copy to (iCloud Drive, Notes, Mail, AirDrop, Drive, a printer) | Only if you chose "Save a copy": a PDF of your recovery words in the clear, as protected as that app keeps it, which we can't see or take back | Nothing from us; whoever gets the file can open your Sylo |
| A Mac you linked | Its settings, its log of calls and its link to your Sylo, in your own account's folders on that Mac | The calls your Sylo makes of it; what they find goes to your Sylo, and so to Cloudflare and the model provider as above |
| A browser you logged in | Its session key, its grant and its session | What your Sylo shows it, while its grant lasts; never a key or a saved login |
| A card's processor | What the merchant's processor keeps, as when you pay yourself | Your card, sent by your phone for one approved payment, and the checkout's request around it |

Of the vault, the backend sees only how many `vault` records there are, their sizes and when a device writes them; your Sylo sees that a
browser task met a sign-in field, on which site, and when the person answered, with a seal padded to one size, and never which logins
exist. The phone can check the filler's key only through your Sylo: someone who controls our Cloudflare account and code could put a key
of their own in its place, as with every key in use there (the honest limit, below).

Of the cards, the backend sees only how many card records there are, their sizes and when a device writes them. Your Sylo sees a payment's
merchant, amount and processor, and in memory, while it runs, the processor's request the box held back and the processor's answer, which
hold a test card, the payment's secret and the page's billing fields; never a card's number, expiry or code, nor which card paid. Nothing of
ours holds a card: it opens only on the phone, which sends it only to the host a recogniser of its own build names.

The split that matters: **a breach of our database alone opens nothing** (it holds ciphertext and wrapped keys, but no key that opens them), and
**a breach of Cloudflare's storage alone opens nothing at rest** (sealed state and a master secret, but not the deposits and data, which live at
Railway).

**The honest limit:** Cloudflare runs your Sylo, so while it works, what it's using is in memory on Cloudflare's servers, and nothing is
hardware-attested. Someone inside Cloudflare's running servers, or anyone who can deploy our code, can read what a Sylo is using while it's awake.

## Portable by design

- **`packages/` runs on Workers and Node.** `cloudflare:*` imports and bindings stay in adapters in `apps/edge` and `apps/keyrelease`.
- **Every Cloudflare-only capability** (the browser box, key release, blob storage, alarms) sits behind an interface.
- **The `sylo` catalogue** also builds as a Node binary.
- **The backend** uses nothing host-specific beyond its deploy config.
- **A standalone server** runs the same edge Worker on workerd (Cloudflare's open-source runtime) next to the backend and Postgres, for a person with no
  account of ours: the deployment `standalone`, which answers as production does but has no jurisdiction and reaches nothing of ours
  ([`standalone.md`](standalone.md)). Its backend's side and the image that runs both are still to come.

## Environments

- **Staging** gets every merge to `main` that changes what the edge Worker is built from. **Production** deploys only from a `prod-*` tag the release team
  pushes on a commit of the `production` branch ([`docs/ops/ci.md`](../ops/ci.md)).
- **Every other branch** deploys nothing: a change is tried on a developer's own machine (the edge, the backend and the app all run locally),
  then on staging once it has merged.
- **Each one's addresses are written once,** in [`packages/protocol/src/deployments.ts`](../../packages/protocol/src/deployments.ts), as constants a
  build reads when it is built: nothing a request, a link, a frame or storage carries sets one. Code that needs an address imports it
  (`@sylo/protocol/deployments`). What cannot import it keeps a copy (the Rust crates, the vector generators, the Workers' configuration, the web
  app's headers, the phone builds' config, a few scripts), and `tools/src/deployments.test.ts` fails when a copy differs or when a source file names
  one of these hosts without being listed there.
