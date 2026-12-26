# Your Sylo on your computer

- **Status:** designed; its contracts are written into the specs below. The runtime's first step is built (`apps/home`,
  `apps/edge/src/at-home`), and so are the relay (`apps/edge/src/home/`: the tunnel's route and checks, relay mode, channels, the online state,
  the mailbox and the limits), the agent with its keeper (`apps/desktop/src-tauri/src/home/`), the runtime component it runs (workerd for
  each Mac, pinned in the app, signed, notarized and published with each staging release: see below), and the app's channel client
  (`apps/app/src/core/home/`: where the Sylo lives by the device's own chain, the ticket's check, the channel and its fragments, the mailbox
  with its one-turn intents, records through the channel, and a browser companion's pin, chain and channel); the gateway, the runtime's side
  of the tunnel and the moves are not.
- **Specs:** the [home spec](../specs/home/v1.md) 1.13 (the tunnel, the relay, channels, the mailbox, the gateway, the keeper's routes, the home's
  record store, phone calls, the person's own Chrome's channel); client protocol 1.154 (rules 946 to 963, 967 and 968, 998 and 999); backend API 1.22 (rules 157 to 167); device host 1.8 (rules 89 to 92);
  key release 1.6 (rules 60 to 68); connectors 1.16 (rules 105 to 108); commands 1.90 (rules 214 and 215). The crypto objects (1.33, rules 265
  to 285) and key release specs hold its objects: the home fact, the home
  ticket, the tunnel proof, the channel, the mailbox item, the one-turn intent, the move statement, a home's release receipt and the package.
- **Lane:** `sh`, with `loop` (the relay), `api` (host requests), `desktop` (the agent), `key` (the crypto) and `app` (the channel client).

## What it is

A person can keep their whole Sylo on their own computer, a Mac or a PC, instead of our cloud: its conversation, notes, Mepedia, files,
routines and connected accounts live on that computer's disk, sealed as they are in the cloud, and it runs there. They still reach it from
their phone anywhere. Our cloud carries the traffic between their devices and their computer without being able to read it, and makes the
model calls and other paid calls on the computer's behalf, since our keys and our money can't live on the person's machine.

The computer must be the person's full device with its keys in secure hardware: a Mac with a Secure Enclave on macOS 14 or later, or a PC whose
TPM makes P-256 keys, on Windows 11 (build 22000) or later, with Windows Hello set up (a PC's device has no presence key without it). Either holds
a Sylo in a release channel's build that carries the runtime component, its backend and the home's bundle (a PC's component is Windows' x64
workerd, which a PC on ARM runs emulated; a staging release builds the bundle for each system, which Windows' setup puts beside the app and the
Mac's app carries inside it, sealed by its signature); a build without the bundle would run the agent's fixture, so it takes no Sylo in. A
developer's build on staging stands in for one on a PC. No build for Linux can host. The desktop app checks all of it itself and tells
its window (`home/facts`, `home/hosting.rs`), which offers This computer only where it holds (`apps/app/src/release.ts` `computerHomeAvailable`).
Where this page says "the Mac", a PC does the same unless "On a PC" below says otherwise.

## The shape

```
 Phone / other computer / browser                      Our cloud (Cloudflare + Railway)
 ┌──────────────┐  WebSocket (session token)    ┌──────────────────────────────────────────────────┐
 │ app          │──────────────────────────────▶│ edge → the person's Durable Object, as a RELAY   │
 │  home channel│◀── end-to-end, opaque ───────▶│  · no keys, no data, no activation               │
 └──────────────┘                               │  · forwards channel messages                     │
                                                │  · sealed mailbox · online state · gateway       │
                                                │  · ledger and Sparks · OAuth callback            │
                                                └───────────────▲───────────────┬──────────────────┘
                                  one outbound WebSocket        │               │ gateway: model providers
                                  (tunnel proof, home ticket)   │               │ (zero retention), search,
 The person's Mac ──────────────────────────────────────────────┘               │ Composio, OAuth exchanges
 ┌──────────────────────────────────────────────────────────────┐               ▼
 │ Sylo.app (window: a client like the phone, through the relay)│   backend: account, devices, heads,
 │ Sylo.app --home (launchd agent: keeper, supervisor, release) │   Unlock Log, push, recovery wrap,
 │    └─ workerd: the edge's own Sylo, SQLite and files on disk │   vault, a move's sealed package
 │         · hands on 127.0.0.1 with a per-boot secret          │
 │         · its own fetches reach public addresses only        │
 └──────────────────────────────────────────────────────────────┘
```

- **The runtime** is the edge's own `Sylo` class, built from the same commit, running in workerd, the open-source runtime Cloudflare's
  Workers use. The cloud object and the home object are one piece of code, tested in the same runtime.
- **The runtime component** is workerd itself, one program for each Mac (about 34 MB to download for Apple Silicon and 37 MB for Intel,
  124 MB and 130 MB unpacked) and one for Windows on x64 (about 33 MB, 97 MB unpacked), downloaded only when a person chooses their computer. It is Cloudflare's own build at the version `apps/home` runs
  and tests on, taken from Cloudflare's npm package by the integrity our lockfile pins, and **redistributed re-signed by us**: our Developer
  ID, the hardened runtime and only what V8 needs, which the app itself doesn't have (JIT, and on Intel unsigned executable memory, as V8
  there doesn't use JIT memory), notarized by Apple and signed again for
  the channel as the app's updates are. The app pins its version and the SHA-256 of each program's code, and checks the file, its signature
  and that digest before every start. Windows' is signed with our Authenticode certificate once Windows signing is on, and unsigned until then,
  as the app is; its digest (of the PE as Authenticode hashes one) is the same either way. Building workerd from source, so a home runs nothing we
  didn't build, is a later launch check.
- **The agent** is the desktop app's own executable, started by launchd in the background. It supervises the runtime, keeps it awake while
  it hosts, and is the **keeper**: it signs what the runtime needs signed, with no window, for one request at a time in a crypto core
  instance it ends before answering. Its tickets and tunnel proofs and the host requests the backend lists for a home need nothing of the
  account, so it signs them with the device's background key alone and leaves the root key sealed (crypto objects spec, rule 297); it opens
  the Mac's device, root key included, only for the releases it makes with the key-release Worker's checks, each logged in the Unlock Log
  first, and for a move's keys. It keeps its
  pin, cancel records, stamps and budgets in `home/keeper.json` (public and content-free), and holds its clock to the edge's.
  It also carries the runtime's calls to a model the person runs on the Mac, in Ollama, LM Studio or another app that speaks the OpenAI format at an address they typed
  (`/model`, the home spec, rule 74): the app, address, model and room come from a file the desktop app writes when the person chooses the model (what runs is what this
  Mac tested, whatever a frame says), the key, if the app asks for one, stays in the Mac's keystore, nothing of the prompt is kept, and the prompt goes only to the address the person typed, on this Mac or a private-network address they typed there (a Tailscale address among them), as plain http over that network, never through Sylo's services. A call lives as long as the runtime's: its own three places apart from the
  bridge's sixteen (a fourth is `busy`), the edge's own time limits, and the app's connection closed the moment the runtime hangs up.
- **Updates** on a Mac that hosts are the agent's (the home spec, rule 49), the one place the desktop app installs without the person's
  press: at any hour while nobody uses the Sylo (unless the person turns "Update automatically" off), at once when the relay refuses the
  runtime as too old, or on Restart. Only a newer build of the channel, signed by the key the app was built with and carrying this app's
  own code signature, with its own workerd made ready first. The runtime is drained (runs, the `update` notice that drops its keys, the
  stop), its storage cloned, the app swapped in one step; if the new runtime's object doesn't start within three minutes, the
  Mac goes back to exactly the version it had, on the storage it had, and never takes that version again. A PC does the same with its build's
  setup: the storage copied and the app's own files kept, the setup run as an update, which starts the new agent, and both put back if the new
  runtime doesn't start.
- **The relay** is the person's existing Durable Object at the edge. Once the person's signed device list names the Mac as home, it stops
  being their Sylo and becomes a relay: it makes no keys, takes no intent, reads no record and runs nothing.

## On a PC

The same runtime, relay, channel, gateway and moves; what Windows does its own way (`apps/desktop/src-tauri/src/home/`):

- **The agent** is `sylo-desktop.exe --home`, started by a Scheduled Task of the person's (`login_task.rs`): at each login and within a minute of
  any end, as the person and unelevated, made from XML without administrator rights. A home moved off the PC takes its task away last.
- **The keys** are P-256 keys in the TPM through CNG (`keys/cng.rs`), never exportable; their blobs are sealed with DPAPI for the person, in the
  app's local (not roaming) data folder. The person's presence check is Windows Hello in the system's own dialog over the window, which the app
  asks for before a presence key signs; the key itself doesn't ask for it.
- **The home's folder** is `%LOCALAPPDATA%\<identifier>\home`, or `Sylo\home` in a folder the person picks as the Sylo is taken in, made with a
  protected DACL that lets only the person in (`private/windows.rs`); links are looked at and never followed.
- **The bridge** is a port of `127.0.0.1` held exclusively, answering only the runtime's process, which it reads from the TCP table (the home
  spec, rule 73), where a Mac has a unix socket.
- **The runtime** runs in a job that ends it with the agent, with an empty environment but the system's own folder and a temporary folder, and no
  sandbox of the system's (as on a Mac, it runs as the person); what it may reach on the network is workerd's own configuration.
- **Its window's words** name it "this PC", as Windows does, where a Mac's say "this Mac" (`apps/app/src/core/home/copy.ts` `thisComputer`), and
  its setup asks for no permissions and offers no Open at login: Computer use, Sylo in Chrome and the window's start at login (in the Mac's
  menu bar) are the Mac's. What starts at login on a PC is the background process that holds the Sylo.

## Who holds which key

| Thing | Where |
|---|---|
| The account's root key | The person's devices, the computer that hosts among them (sealed by its Secure Enclave on a Mac, its TPM on a PC) |
| Scope keys | The runtime's memory while a device is connected, for a routine's run, or for one turn after waking; never on disk |
| Routine keys, and a logged-in browser's | Released by the agent on the Mac (a browser's to its channel, under its web login), under the same checks the cloud's key-release Worker makes, and logged in the Unlock Log. No deposit is made, not even when a browser logs in, so nothing in our cloud can unwrap a home Sylo's keys |
| Our service key, our model and Composio keys, OAuth client secrets | Our cloud only. Nothing of ours is on the Mac |

"Awake" keeps its cloud meaning: the runtime holds keys only while a device of the person's is connected (and up to an hour after), for one
released run, or for one turn a device asked for. A Mac that sleeps, is locked with nobody connected, or has logged out holds none.

## How a device reaches it

- The runtime holds **one outbound WebSocket** to the edge (the tunnel). No port is opened on the person's network.
- The tunnel opens only with a **tunnel proof** signed by the Mac's own device key and a **home ticket** naming the runtime's keys, and the
  relay takes it only from the device the person's signed chain names as home.
- Each device opens a **home channel** (Noise IK, in the crypto core) to the runtime's key in the ticket, after checking the ticket against its
  own chain. Inside the channel the device and its Sylo speak the ordinary client protocol, so the app's chat doesn't learn where its Sylo
  lives.
- A device never takes a Sylo that answers in the clear while its own chain says it lives on a computer: neither a bug nor our backend can
  send its keys to the cloud.
- The person's records (notes, Mepedia, files) are read and written on the Mac, through the channel. The backend refuses them for a home
  account, from our edge's key and from devices alike; the vault stays with the backend, opened only by devices.

## Asleep or off

The relay tells devices whether the Mac is online, starting, updating, asleep, failing or offline. Chat still opens with its cached history.
A message written while the Mac is away stays on the device and is also left at the relay as a **sealed mailbox item**, which the relay can't
open, with a **one-turn intent** so the Mac can answer that one message when it wakes, then drop the keys. The intent names its item, and the
Mac takes an item only under the intent that names it, so the relay, which could seal an item as well as a device, can't have the Sylo act on
words it wrote. A message whose intent no longer
opens anything there (the Mac's Sylo started again since, or the intent ran out while it slept) is moved aside at the relay and waits for the
person's next session, so it never holds back newer ones. Nothing ever falls back to a cloud copy.

## Paid calls

Every paid call (the model, search, transcription, pictures, clips, embeddings, Composio, an OAuth client's token exchange) leaves through the
relay's **gateway**. The gateway chooses the model and the provider itself, adds the zero-retention and no-collection settings, checks the
account's day and Sparks, calls with our key, streams the answer back and books the cost. It makes a call only for a device connected now, a
routine the person signed with a presence key, or the one turn a device asked for, so a changed runtime can't run up a bill.

A clip is made by the gateway's `video` role with the cloud's own clip maker, and kept in the person's Files on the computer as in the cloud. Its route
is the one paid call that is not zero retention (the provider keeps the clip for a short time so it can be fetched), wherever the Sylo lives.

The relay's ledger is the account's, and it holds more than the gateway's calls: a phone call's time, and the week before the move in. After each booking the
relay tells the runtime the week and the day as it holds them (`ledger`, the home spec's rule 28), so the meter in Settings, its rows, and the check before
a paid call read the account's own numbers. The computer's object still counts the day's calls itself, which hold the person's own model to the day's
ceiling, and which Hub app its work came from, shown inside the relay's total.

The plan is the relay's to say too. A computer has no `ADMIN_ACCOUNTS` and no backend of its own to ask, so the ledger also carries the plan the relay has the account
on, its Sparks a week and its day's ceiling (from the tunnel's minor 28), and the computer's checks use those and never a plan of its own. Until the relay has told
one, because it has not read the plan yet or is an older one, the computer refuses nothing on the week or the day and the relay's gateway holds both; it never
takes an unknown plan for Free (`Services.planSource`).

A person's own model, with their own API key or ChatGPT plan, goes from the Mac straight to its provider and never through the gateway.

## Connected accounts

A Sylo on a computer connects the same accounts a cloud Sylo does, with the same flows, states and errors (the connectors spec, rules 105 to
109). What only our cloud holds is reached through the relay:

- **The callback.** Before the Mac sends a device a consent URL or a Connect Link, it registers the flow's nonce with the relay. The provider
  sends the browser back to the edge's own callback, and the relay passes the code (or Composio's answer) to the Mac only for a nonce it
  registered and hasn't seen, once; it holds it while the Mac is away, until the flow's 10 minutes end. The PKCE verifier never leaves the Mac,
  so a code the relay holds opens nothing.
- **The client and its secret.** The Mac's build carries the environment's plain connect settings (the callback, the return addresses, each
  provider's client id, each connector's backend and Composio auth configs) and never a secret. A code's exchange, a renewal and a revocation
  for one of our clients go to the gateway with the grant alone; the gateway adds the client's id, secret and redirect and passes the
  provider's answer back as it came. A code's exchange and a revocation are made only while a person is connected; a routine's run renews a
  token under its own receipt, and nothing else.
- **Composio.** Every call to Composio (a Connect Link, a tool or a proxied provider call, the person's accounts, a deletion) is the gateway's,
  under the person's Composio user, which only the relay holds. The Mac never makes a user and never names one.
- **The tokens** live only on the Mac, sealed in its records. Every call to a provider's API with an access token goes from
  the Mac itself.

## Phone calls

A phone line needs a public address, our numbers, our keys and our money, so a Sylo on a computer has its calls run by its relay, for as long
as each one lasts (the home spec, rules 55 to 64). The Mac proposes the call as a cloud Sylo does; the relay runs the policy and the paid
lookup, and places the call only with the device's approval of exactly that call, or the person's Transcendence envelope, which it checks
itself against its own chain, taking every detail it dials from the signed action object. Then the same calls desk as in the cloud runs the
call: the line, each turn through Sylo's own model under the account's ledger and Sparks, the caps and the end. The brief and the transcript
live in the relay's memory and in a checkpoint sealed to the call's own key, which never rests in storage; the call's frames go to the Mac,
which shows them on the person's devices. At the end the relay seals the card and the record to the person's own public key, keeps them with
the recording's sealed parts until the Mac takes them (or for seven days), and then deletes everything but the content-free columns the
person's limits count. While the Mac is asleep a call goes on to its end; a device stops it directly at the relay with a signed request.
Listening in and the person's own voice aren't offered for a Sylo on a computer yet.

## Who sees what

What our cloud (the edge, the relay, the gateway and the backend) sees and doesn't see for a Sylo that lives on a computer:

| Sees | Doesn't see |
|---|---|
| That an account's Sylo lives on a computer, which device hosts it, and when it is online, asleep or updating | Any stored data: messages, notes, Mepedia, files, routines, connected accounts |
| The size and timing of channel messages, and which connections open channels when | What the channel messages say, the session intents, the keys they release |
| Mailbox items as ciphertext: how many, how large, when | What they say |
| **Gateway traffic in the clear, while each call lasts:** model prompts and outputs, search queries, transcription audio, picture prompts, a clip's prompt, first picture and the clip, Composio calls and the person's accounts there, OAuth codes, token exchanges, renewals and revocations | Nothing of it is kept: logs hold counts, statuses and codes only |
| A connect flow's nonce, and its code until the Mac takes it (at most the flow's 10 minutes) | The PKCE verifier, the tokens the code buys, the connection records |
| **A phone call while it lasts:** its brief, its transcript and its audio, as for a Sylo in the cloud | Its record and recording after it ends: sealed to the person's keys, held only until the Mac takes them |
| The day's spend, the Sparks, the Unlock Log's entries (sealed), push tokens | |
| A move's package: how large, when | What it holds (sealed rows inside a package sealed to the person's keys) |

So the honest sentence is: your Sylo and everything it keeps live on your Mac; to think, its model calls pass through Sylo's servers to the
model provider, which keeps nothing; with your own model, not even that. A phone call is handled by Sylo's servers while it lasts; what is
kept of it is sealed and goes to your Mac.

## Packages and moving

- **No backups, for any computer.** A Sylo on a Mac or a PC keeps no copy at our backend while it lives there, on any plan: nothing of it is
  stored with us between moves, the move's steps say nothing of backups, and Settings offers none. A lost disk is a lost Sylo (Time Machine
  aside). The one package a computer makes is a move back's, sealed to the person's own keys, which the cloud takes in and deletes. A Mac that
  kept backups under an earlier build leaves them at the backend, untouched, and counts its next package's `seq` on from its record.
- **How a package is made** (the home spec, rules 45 and 66): the background process asks the runtime for a package once it holds for the
  move; the runtime seals the parts to `core`'s public key while it holds no key and sends them, with the package's file list, through the
  keeper; the background process uploads the files the backend doesn't hold yet straight from the store's folder, signs the manifest with the
  computer's background key for exactly what its keeper sent, and stores it last. A file is a blob's envelope as the store keeps it, named by
  its hash and stored once whatever number of packages list it. At the plan's storage the package stops, what was stored of it goes, and the
  move back with it.
- **Restoring.** A Time Machine copy of the home folder of the same account is taken in where it is (its rows are
  sealed to the account's keys, not to the old Mac); the old Mac's device and keeper records are dropped, so receipts count from 1 again and
  routines wait for a device to be used. Another account's folder is never run, and is left as it is.
- **Choosing the folder (Windows, so far).** While a Sylo is being taken in, before anything is made, a native dialog asks where it lives: the usual folder
  (`%LOCALAPPDATA%\<identifier>\home`) or one the person picks in the system's folder picker. A picked folder gets `Sylo\home` inside it, and a note in the
  app's data folder (`place.json`) names it, which the window, the agent and an uninstall all read. A folder is refused on anything but NTFS or ReFS, which
  alone hold the permissions the home relies on; on a network drive or a disc; where a sync client copies it; through a link; with a path too long; holding a
  home's files already; or with under 1 GB free. The keys stay in the PC's TPM, so a folder taken to another PC opens nothing. While a picked folder is missing
  nothing makes it again, as a new, empty home would stand in for the person's Sylo: the agent ends at once and the login task tries it each minute, the window
  says the drive isn't connected, once each time it goes, and the relay holds messages meanwhile. A running agent looks for the drive too and ends its runtime
  when it goes, even if it is back by the next look, because files held open on it stay dead and the runtime's health check reads none. For now the folder can't
  be changed once chosen.
- **What lives on the Mac has no quota.** The Mac's disk is the only limit, for the store's records and files and for the totals a cloud Sylo holds a
  person to: attachments past 250 MiB and a Library past 600 items or 256 MiB are kept there (`Services.keptTotals`, which a home leaves `notHere`), while
  a file's, a message's, a document's and a turn's limits stay. The runtime refuses a write that would leave less than 1 GB free, and says so: it
  can't ask the system what is free, so the agent reads it with each health check and tells the runtime when it crosses that line (`disk`, the home
  spec's rule 47). Meanwhile a message is still taken and waits in the outbox, which writes it as soon as the agent says there's room. The outbox works
  here as in the cloud: a song's record waits for a live intent naming `files`, and holds up no message. The Drive's bar counts what the Mac's store holds as the cloud counts what it holds, in the same
  parts, against the plan's storage; nothing there waits for room under it (the home spec's rule 38).
- **Taking a new person's Sylo in** (nothing to move): the Mac asks with a sheet of its own, then the person's Touch ID or the Mac's password,
  under which the Mac's own presence key signs the move and the home statements and its root key the head that names it as the home. Before
  that head is stored nothing has changed anywhere; the Mac checks under the move statement that the account has nothing to move, its window
  posts the head, and the Mac reads it back before it keeps its device's record and starts hosting. A Mac hosts one account per person.
- **Moving in** (cloud to Mac): the cloud Sylo stops starting work but keeps taking messages, exports a package, and the Mac imports it.
  The move commits only when the Mac's device signs a head naming itself as home. The cloud keeps everything until the Mac has taken the
  messages that came in meanwhile, so a failure at any step leaves a whole copy. A cloud Sylo that couldn't make that tail at the commit holds
  none, and the Mac then goes on with the package it took in and tells the relay, rather than both sides waiting for good (the home spec, rule
  52): what came in after that package doesn't reach the Mac, but the relay keeps its copy, which alone holds it, no longer as the Sylo: a
  move back takes a package the Mac made after it over it, and with none takes the copy and says the Sylo is back as it was then. After the tail the Mac copies what the backend still holds of the Sylo and deletes only what its
  store then holds; what it can't take stays at the backend for its next try (rule 53). A head that names a home deletes the account's
  deposits at the backend at once (backend API rule 163): a move rolled back before the Mac took the tail has every routine wait on a
  device's new deposit. A move that can't go on before the commit (an export past the plan's
  storage, a window closed before the package was ready, the person's cancel) ends at the cloud at once, not after the move's half hour.
- **Moving back from the Mac** (the home spec, rules 65 to 67): Settings → Your Sylo → Move to the cloud. The Mac asks with its own sheet, then
  Touch ID or its password, under which it signs a move statement to the cloud, the home statement leaving it and the head without the home.
  The runtime holds still (devices see "moving to the cloud", their messages wait in their outboxes), makes the move's package, whose files
  go up with it, and tells the relay. The window posts the head. Once the Mac's
  keeper has verified that head against its own chain, the Sylo is the cloud's: the Mac stops its runtime, which from then on would serve
  nothing, and starts none while it keeps its folder (the runtime itself never lets go of its hold once that head reached it; the keeper's or
  the relay's `not_home` only has it read the chain from the relay to see, as either says so too for a chain it couldn't read). The Mac keeps its folder until the cloud says it took this
  leave's own package with nothing left to put back or set aside, however long that takes (no clock deletes it, and neither does a leave
  record the agent can't read), then deletes the folder, its device's, keeper's and leave's records last, and unregisters its background process
  only once the folder is gone; a delete that fails is tried again at the next start, which launchd and the login task make at once. The
  device's keys stay: the Mac is still one of the person's devices. A Sylo larger than the plan's storage can't move back, and the person is
  told. A PC takes the same steps with Windows Hello (the agent's code is the same, `agent/leaving.rs`), and a folder the person picked goes
  with its note. The window follows the move in `home_status` (its `leave`) until the computer's keeper has verified the head, and passes the cloud's word
  that it has the Sylo back (`home_back`) to its agent once, only for this computer's own leave, a word given after it began that names its
  package with nothing left or set aside (`apps/app/src/core/desktop/home-back.ts`), which the agent checks again; until then a move home to
  that computer waits (`putting_back`), and so does a move home anywhere while the cloud still puts things back. The agent's decisions are kept
  beside the app's own log (`leave.log`), as its own log goes with the folder. The press opens the move's own window in Settings' place, as the move
  in's does (`apps/app/src/features/settings/home/MovingToCloud.tsx`; the app runs the leave once for the signed-in account, whichever page shows,
  and forgets it when the account changes), and the window and Pod show the move as one set of steps
  (`apps/app/src/features/settings/home/move-back.ts`): the Mac's from `home_status` (the keys, the pause, the package with what it sent so far,
  which the agent counts beside its leave record in `leave-upload.json`, and the hand-over), then the cloud's from `home_back_progress`, which a
  held Sylo sends after each `hello` and as its steps change (importing, putting back with what is left, set aside and asked of a device, done).
  Past the hand-over the window can be closed. It says the Sylo is in the cloud only once the cloud's word is whole for this move's own package, or
  once a cloud whose copy stayed whole, which tells nothing, has given a full sync begun after the chain named it with nothing to bring back; where
  it can't go on by itself (records set aside, an older package or none taken, a leave record the Mac can't read) it says the Mac keeps its copy.
  Other devices see the same steps, the Mac's as the relay's `leaving`.
- **Moving back without the Mac** (lost, dead or stolen; the client protocol, rule 997): from any other full device, Settings → Pod, or
  removing the Mac in Settings → Devices, which drops the home in the same head. The device first says what happens, and the person accepts
  before its presence check: with the Mac online it sends everything to the cloud first; with it offline, or where the device can't tell, the
  Sylo starts in the cloud from what Sylo's servers hold, and the Mac sends its copy when it comes back online. A head that still lists the Mac
  (a **drop**) never wipes it first (the home spec, rule 67): its runtime holds for that head, its agent makes the move's package under it and
  stores it as a computer the newest head left (backend API rule 158), and the folder stays until the cloud's word names that package whole,
  as after a leave. The cloud waits for it up to 30 minutes when the Mac's tunnel was open at the head; one that comes later, within 30 days,
  is taken in beside what the cloud wrote meanwhile, its records put back where the backend lacks them, never over a newer one (the client
  protocol's change `home-drop-sends`). A head that removed the Mac wipes it at once, as it can no longer store anything. The relay says which
  it was (`home.mode` `left` with `by`, `online` and `listed`). The Mac's own window never offers this: it reads that it hosts from its own
  chain as well as from `home_status`, says it's checking while it can't tell, and its native code refuses a drop of a home of its own
  computer (`this_computer`). Only a head the keeper verified ever deletes anything.
- **In the cloud again** (the client protocol, rules 995 and 996; backend API rules 171 to 173): the person's Durable Object holds until a device
  brings a session, lists the packages itself and takes the newest the home device signed, restarts, writes the home's records and files back
  to the backend at their own versions (only where the move's own cleanup deleted the same content, or nothing was ever held), each under an
  intent naming its scope (the session's for `core` and `conversation`, a sub-intent asked of the devices once for the others, waited for a
  minute at most or until a device declines, what is still left then going back when one comes; a write the backend refuses for good is set
  aside, never a reason to hold), keeps no home store past the import's restart, writes the box's saved
  home back to the box store, deletes every package, and asks devices to deposit each routine again. A browser logged in while the Sylo lived on
  the computer has no deposit, so it is refused and logs in again. Devices are told from when their history runs.
- **One package for all three.** The same code exports the storage in the cloud and at home: every table and the KV storage, with the storage's
  version, sealed to the person's `core` key without holding it. An importer checks the manifest against its own chain, takes the package
  whole or not at all, refuses one from a newer version of Sylo ("Update Sylo on this Mac first"), and brings an older one forward.

## What is checked where

| Guard | Where |
|---|---|
| The day's ceiling, Sparks, per-feature caps | The gateway, in our cloud |
| Which Composio account a call may use | The relay's own record of the person's Composio user |
| OAuth client secrets, exchanges, refreshes | The gateway |
| Approvals for sends and payments, intents, the vault, the autonomy level | The Mac and the person's devices, the same code as in the cloud |
| A phone call's dial policy, its approval or envelope, its caps and its line time | The relay, in our cloud |
| Who the home is | The relay (the tunnel proof), every device (the ticket and the channel) |
| Hands (the Mac's apps and files) | The Mac's host, connecting to the runtime on the Mac itself |

## How it differs from the cloud

The same object runs in both places, so a difference is easy to leave silent: a home binds only what `apps/home/src/config.ts` lists, and everything else is simply absent there. So
what differs lives behind one seam. Feature code never asks where it runs. Each capability is a field of `Services` (`apps/edge/src/services/services.ts`), which `cloud.ts`,
`home.ts` and `standalone.ts` (a server of the person's own, [`standalone.md`](standalone.md)) all fill and `choose.ts` picks once, and a place without one says so with `notHere`,
never an undefined a feature finds out about when a person tries it. What only a home
does, such as moving in, is `HomeRuntime`'s, which is absent in the cloud. Older checks are still moving behind the seam: `tools/src/cloud-home-seam.test.ts` lists them, and fails for
a new one.

Every Cloudflare resource of the edge's Worker has an answer here. `apps/home/src/differences.ts` holds the same answers, and `differences.test.ts` fails if a resource, that file and
this table disagree.

The live Hub (`Services.hub`) is no Cloudflare resource, so it has no row: the cloud and a home both fill it with a plain GET of their environment's Hub host (`hub.sylo.im` or `hub.staging.sylo.im`), whose files are public and checked against the build's pinned keys and hashes, so a home needs nothing bound to read it. Each person's highest head seen is kept in that person's own object.

| Resource | At a home | Why |
|---|---|---|
| `SYLO` | same | The person's own object |
| `LOADER` | same | What an installed Hub app and the picture engine run under |
| `AI` | replaced | The gateway draws a picture, with the model it chooses |
| `KEYRELEASE` | replaced | The keeper asks for a release, with the computer's own proof |
| `IMAGES` | replaced | A library in a sandbox of the runtime's own, with no keys and no network, makes a picture again on the person's computer |
| `NEWS_POOL` | replaced | A home reads the shared pool through the gateway's `news_pool` role: each read carries a time and a number, and your Sylo chooses on the person's computer. |
| `PHONE_CALL` | replaced | The relay runs a call's line and hands the record to the computer |
| `CHAT` | cloud-only | A chat between two people is neither's own object, so no computer holds it. A home refuses the chats' routes |
| `BOX_BACKUPS` | cloud-only | A home has no box, so nothing backs one up. The relay's side reads it for a move |
| `COUNTS` | cloud-only | The anonymous product counts go to the cloud's own Analytics Engine dataset; a self-hosted Sylo sends no count to anyone |
| `HOME_LIMIT` | cloud-only | Limits who may open a tunnel, at the relay |
| `PLACE_LIMIT` | cloud-only | Limits a route only the edge has |
| `containers` | cloud-only | The person's own Chrome is the only browser at a home: `Services.ownBrowser` is `notHere("home")` there |
| `triggers.crons` | cloud-only | Refreshes the shared news pool. A home's work runs from its object's own alarm |

`apps/home/src/runtime-commands.test.ts` runs every command family on a home, in the workerd a home ships, through a phone's chat, and states what each answers. A family a home offers
fails there until it has a row, and a gap's row has to change when the gap closes.

Known to work differently today, each until it moves behind the seam or is decided:

- **Uncensored mode** is the cloud's: `Services.uncensored` is `notHere("uncensored")` at a home, the home does not say the capability and answers its frames `not_here` (`tools/src/cloud-home-seam.test.ts`).
- **Pictures** are made by ImageMagick compiled to WebAssembly (`apps/home/src/image-sandbox/`), so a picture never leaves the computer. It answers what the cloud's service does (`apps/edge/src/test-image-engine.ts`), with two differences: a CMYK JPEG comes out truer to the original than the cloud's, and a damaged JPEG the cloud refuses may be kept. Each picture holds the runtime's one thread while it's made: about a second for a phone's photo, and up to about 15 s for the worst legal file. A file that loops or runs out of heap would hang or end the runtime, as workerd enforces no limit on the sandbox, until the engine moves to a process of its own.
- **What your Sylo says of itself:** `sylo about` and some hints still describe the cloud's browser, or a Mac.
- **Error reports:** the runtime's go through the keeper (`POST /report`, the home spec's rule 75), which holds the tracker's address, takes
  from each event again only the fields an event may keep, sends at most 30 an hour, and keeps a copy beside its logs. The runtime holds no
  address. The agent's own go the same way (rule 40), as the window's page that reports the desktop app's panics doesn't run beside it at login:
  its panics at its next start, with only their place in the app's source, and the first of a short list of its failures in a run, at most 10 a
  UTC day across its restarts (`apps/desktop/src-tauri/src/home/keeper/report/own.rs`).
- **The runtime's log:** the agent reads all the runtime writes and keeps only its own log lines, held to the same field rule as the edge's
  logs, in `logs/runtime-<UTC date>.log` beside the agent's own; workerd's messages, an error's text and a stack are dropped whole, and a slow
  disk costs lines, never the runtime's progress (`apps/desktop/src-tauri/src/home/supervise/output.rs`).
- **The loop:** a home runs the one loop, as the cloud does ([the one loop](README.md#the-one-loop)).
- **The copies of "On its own" logins:** the table (`pod_logins`, `apps/edge/src/pod-logins.ts`) is in the home's own store, as it is in the cloud object, since a home runs the same object code over its store: a full device's `pod_login_put` and `pod_login_drop` land there, the sync lists them, and the pod answers a sign-in request from them under the same conditions (client protocol, rules 1091 to 1093), on every account. A task's key for a browser task names `logins` when the home keeps a copy, and the computer's keeper releases it with the task's other scopes: the keeper checks the intent's own scope list (rule 281 of the crypto objects spec), so it needs nothing of its own. A package does not carry the table: a device made the copies from its Vault and puts them again at its next session (rule 1092), so a Sylo moved to a computer or back holds none until it does.
- **The route between two people's Sylos** (the people spec, rules 36 to 48; `apps/edge/src/peers.ts`): built for a Sylo in the cloud alone so far. The way to another person's Sylo is a service (`Services.peers`, `apps/edge/src/services/peers.ts`): the cloud's is the Worker's own binding to its Sylos, and a home has none (`notHere`), since at a home the call is the relay's, made with its tunnel's account (rule 48 there; the home spec, rules 77 and 78), which is not built yet. Until it is: a home's Sylo keeps the blocked, muted and contacts lists a device hands it, in its own store, and answers `peer_send` `not_available`; the relay of an account at home keeps no list, doesn't say the capability `contacts`, and answers another Sylo's `peerPut` `busy`, so a sender waits and nothing is lost or taken; a relay sweeps nothing either, so sealed items a cloud Sylo held when it moved stay in its storage until then. A package carries none of the route's tables or keys (`peer_*`, `peers.*`): they are the object's own, so a Sylo moved to a computer or back holds no list until the backend's blocks are read and a device hands each pin over again.

## A Sylo on another kind of computer: what the local model needs of a pod

The person's own model is for a Sylo that lives on a computer of theirs, never for one in the cloud, and it does not care which program holds the Sylo there. A self-hosted
pod gets the full Local model setup and the same calls with nothing changed in the loop or the client when it meets this contract, and only this:

1. **The keeper's `/model`.** The pod binds `HOME_KEEPER` and answers `POST /model` as the home spec's rule 74 says: the headers, the error codes, the limits, the one
   address and key kept on that computer and in no frame. The runtime reaches a model only through `HOME_LOCAL` (`apps/edge/src/model/local.ts`, `localPort`), which a deployment with a keeper
   fills and a cloud one never does.
2. **The one fact it reports.** A Sylo that has `HOME_LOCAL` offers `local` in `model_settings.offered` (the client protocol, rule 1070). That is all a client reads
   to know a local model is possible, never which system or program the Sylo runs on. The window then decides its seat from that flag and from the one word the
   desktop app on that computer gives (`home_status`, `where.place === "home"`), in `localSeat` (`apps/app/src/features/settings/model-local.ts`, read by
   `useLocalSeat` in `use-local-seat.ts`): on that computer the full setup, in any other window the line "Set it up on <computer>, where your Sylo lives", and for a Sylo in
   the cloud one line with Move as the way in.
3. **The choice is made on that computer.** The Sylo desktop app on it looks for the apps, runs the real test and writes `model/choice.json` and the key (the home spec, rule 74),
   so a pod on a computer with no desktop app on it offers no local model.
   An app of the person's own choosing is a step of that sheet (`Use another app`, part of Find): they type its address and, if it asks for one, a key; `local_model_probe_address`
   says what answers or why this computer won't dial it (the desktop app's own refusals, by code: a name, `https`, a public address, a port), the test and the choice then name
   the same address and key, and the desktop app keeps them (the address in `model/choice.json`, the key in the keystore). The page holds them only while the sheet is open,
   reads the key back only as how it ends, logs nothing, and sends `model_set` with the app (`openai`) and the room alone.

`apps/app/src/features/settings/model-local.test.ts` holds a Sylo reporting only that flag, with no system named anywhere in the inputs, and shows it gets the whole setup.

## Not in this version

Linux as a host; Macs without a Secure Enclave and PCs whose TPM makes no P-256 keys; backups of a Sylo on a computer; a browser of your Sylo's own (a site's task
works in a window of the person's Chrome, through the Sylo extension, and Watch and Take control show that window); a computer of your Sylo's own to run code on
(`sylo computer run` runs nothing, and a coding session starts only on a Mac that runs them, where the account's deployment serves them); a cloud Sylo reaching a model on the person's computer; listening in to a call and the person's own voice for one; a relay placed outside the EU; a host on
another device of the person's than the hosting Mac; the window reaching its runtime without the relay.
