# Your Mac's hands

- **Status:** the design being built; not every part exists yet
- **Specs it adds or changes:** client protocol 1.1 (device hosts) and 1.2 (side chat names, pins and archives), device-host 1.0 (new), commands 1.1
- **Lanes:** desktop (the Mac app, the device-host spec and the `mac` namespace), loop (the protocol and your Sylo's side), cli (the commands spec),
  app (setup, Settings, Computer use's activity, the phone's view), key (the host proof and signed approvals)

## What it is

Your Sylo can work in the Mac's own apps when the person asks: Mail, Messages, Notes, Calendar, WhatsApp, Contacts, their files, and tabs in Safari
and Chrome. It works the way a person would. It reads what an app shows, clicks and types in it, and uses an app's own scripting where the app has
some.

The person stays in charge:

- **They choose no apps.** Your Sylo can use any app on the Mac once macOS's own permissions are on (Accessibility, Screen Recording, Full Disk
  Access), each of which the person can turn off. Three kinds of app are out of reach: System Settings, password managers and Sylo itself.
- **It asks about little, and asks about the right things.** Only a payment asks every time. A send or a delete asks after the work has read
  something from outside (a page, a mail, a message), since that text can try to steer it. The ask is a panel the Mac draws itself. Neither the page
  in Sylo's window nor your Sylo can draw, answer or skip it. Folders still have their own settings.
- **An activity list** on the Computer use page lists every step. The Mac logs every call, but All leaves out the quiet reads of Claude Code that simply ran (the `code_` ops whose class is `see`), which Remote's screens make several times a minute; a read that was asked, refused, stopped or failed still shows. **Pause** stops everything at once, from the menu bar, Settings, any Ask or the phone.
- **The phone and the Mac are one conversation.** A request typed on the iPhone can use the Mac when it is online. The phone shows what the Mac is
  doing, and the Mac's window shows the phone's sidebar.

It also runs the person's own coding programs. In a folder the person chose, it starts Claude Code, unmodified and signed in the way the person
signed it in, and carries its events back to the conversation (see "Running programs" under Safety).

Setup asks for three macOS permissions. It encourages all three, because a Mac that can do the most is the one Sylo is most useful on, and each is
skippable:

- **Accessibility**, to click and type, and to read windows as text.
- **Screen Recording**, to read what a window shows, through text recognition on the Mac.
- **Full Disk Access**, to work in Desktop, Documents, Downloads and other disks without a prompt per folder, and to read Messages history without opening a chat. Setup offers it and it can be skipped.

Four decisions shape everything below.

1. **The loop stays where it runs.** Your Sylo's Durable Object runs every turn and background run, with `sylo` as its only tool. The Mac runs no
   model. It is a **device host**: it carries out one call at a time and enforces the person's settings.
2. **The Mac decides, in native code.** These live in the desktop app's Rust: the folder settings, the payment and outside-content floors, the protected apps, the rate
   limits, and the Ask itself. Your Sylo, the model and the page in the window can't loosen any of it. The page can tighten settings, or ask the
   person to loosen one through a native confirmation.
3. **The page is not in the path.** The Mac's native host opens its own connection to your Sylo. The page in the window never sees a call, a result or
   anything read on the Mac. So a script in the page can't read the person's apps, and can't pretend a call came from somewhere it didn't.
4. **Text first.** The configured model reads text only. The Mac reads windows through the accessibility tree. Where that is thin, it takes a picture
   of the window, reads it with macOS's text recognition, and deletes the picture. Pictures never leave the Mac. Sending them to a model that reads
   pictures is designed (see "Later") and off.

No crate enters the desktop app's `Cargo.lock`. The native code uses crates Tauri already brings, plus macOS's own tools: `screencapture`,
`osascript`, `textutil`, `mdfind`, `sqlite3`, `caffeinate` and `open`.

## How it works

```
iPhone app ───────────── client connection (sylo) ───────┐
Mac window (the app) ─── client connection (sylo) ───────┤
                                                         ├── edge Worker ── your Sylo (Durable Object)
Mac host (native Rust) ─ host connection (sylo.host) ────┘     turns, runs, `sylo mac …`
```

A Mac signed in to Sylo has two connections:

- **The window's page:** a client like any other device.
- **The native host:** carries only calls and their results. No replay, messages, presence or keys.

### One action, end to end

1. The model runs `sylo mac notes-add --title "Groceries" --text "eggs, oat milk"`.
2. The `mac` handler checks the flags, and for a consequential action that its manual was read in this run. It then builds the op's arguments and
   calls `ctx.hands.call`.
3. Your Sylo checks the arguments against the device-host spec, picks the Mac, and sends `host_call`. It picks the only Mac online, or the one `sylo
   mac use` chose.
4. The Mac's native host runs the call through one pipeline (see Safety). On the way it may show the Ask. It appends to the activity log, then redacts
   and caps the result.
5. The host answers with `host_result`. A result that changed something carries its grant: `policy`, `task` or `asked`.
6. The handler refuses a send or delete result without `asked`. It wraps the text as content from the Mac, and the model reads it.

### Keys

Host calls happen only inside turns and runs. So they happen only while your Sylo holds keys from a session a device signed. The host holds no keys
and needs none. A sealed Sylo without keys makes no host call.

### Continuity

The phone and the Mac share one conversation in one Durable Object.

- A message from the iPhone starts a turn there, and its `sylo mac` calls go to the Mac if it is online.
- The phone shows each Mac step, such as "Checking your calendar on your Mac", and "Waiting for you on your Mac" while an Ask is open.
- Stop on any device cancels the Mac's call and withdraws its Ask.
- If no Mac is online, your Sylo says so. A background task can wait for the Mac (`sylo mac wait`) and carries on once its host connects. If your Sylo
  has dropped its keys meanwhile, the Mac's own window brings a session, since it is a device of the account.

The Mac's window shows the same sidebar as the phone. Side chat names, pins and archives sync, so every device lists the same chats.

### Several Macs

Each Mac has its own host id and name.

- With one Mac online, calls go to it.
- With several, `sylo mac use --mac <id>` picks one for the rest of the run, and again to move to another. A call made without a choice goes to the Mac the person's message was written from, when it came from one that is online, else the Mac the person used last (with none kept, the one that connected most recently), which becomes the run's choice (only a turn the person sent sets the Mac used last; a run or task uses it and never moves it), and the answer carries which Mac in a field of its own (`HostDone.picked`) that `sylo mac` prints as a line above the Mac's text, never inside it. `sylo mac status` marks that Mac "used last".
- A Mac is addressed by its host id, never by its name. `sylo mac status` lists each Mac with its id, name, state and whether it is the computer the person
  is writing from ("this computer"), and `use` takes the id, or "this", or a name only while exactly one Mac goes by it. Two Macs with one name are shown
  apart by the end of their id; an away Mac is listed as it always was, with neither name nor id, and a choice of it by a name it last said fails as not connected; a linked Mac that is away, or has not said its name since your Sylo woke, never blocks the choice of another. The choice is
  kept per turn and run by id (`apps/edge/src/mac-pick.ts`), and a call goes to the chosen Mac through `Hosts.callOn`, which holds every rule `call` does.
- Which Mac is "this computer": the desktop app says it in `hello.client` as `+m.` and the first 12 characters of the id its Mac keeps (client protocol rule 824),
  and the edge names the one linked Mac whose `machine` starts with them. An app that says none, with exactly one Mac online, is taken to run on it.
  The model reads it as `[from: Sylo desktop app on <name>]` on that message, beside a phone's and a web page's own lines (client protocol rule 824), so "this computer" means the Mac a desktop app's message names, and from a phone or a browser, with several Macs, it asks which.
- Your Sylo never routes a call by what a host says about itself.

### One computer, not two rows

The Mac's app and the Sylo extension in the person's Chrome are two hosts on one computer. Each says the same `machine` (client protocol
rule 825) so the Computers tab lists "Bison" once, with the browsers connected on it inside its row, instead of two unrelated ones. The
id is random, kept per account on the Mac, and given to the extension through Chrome's native messaging by the app's own program; the
app keeps the host manifest Chrome needs for that. A computer without the app, an extension that is not in the person's Chrome profile
or an edge older than 1.84 simply says none, and the rows stay separate. `apps/desktop/README.md` ("The Mac's own connection") has the
mechanics.

### The extension connects by itself

The Sylo extension has nothing to fill in and nothing to press (`apps/extension/src/pair-host.ts`; the design and its security reasoning are in the
lane's `DESIGN.md`). It starts its own pairing when it is installed and when Chrome starts with no link (at most once in 15 minutes, and not again for a
day after the person declined or ended one), and when its popup is opened with none. It names the computer from the Mac's own name, asked of the app's
native host (`computer`), or from the platform when no app answers; nobody types a name, and the person renames the computer later in Settings,
Devices. With the app running, the extension hands the pairing's code to the native host (`join`); the app takes it (`hands_take_join`), opens its
approval sheet, "Let Chrome on Bison use your Sylo?", and the person taps Approve; the grant is signed with the app's background key, so nothing else is asked. The order of things does not matter: the extension offers the same code again every few seconds while it is the one shown, whether the app answered `closed` (not running, or not signed in yet) or `running` (a code can be lost between the host and a screen), and the app remembers a code a screen took for two minutes so the repeats open nothing a second time. A code taken while setup is still going is shown on setup's own Chrome page (`/where/chrome`), since the router's gate shuts every other route until setup is over; once the app is open it goes to the pairing screens. An extension older than 0.1.2 does not say it accepts such a grant (crypto objects rule 109), so the phone says "Update Sylo in Chrome to connect" and signs nothing: no fingerprint prompt stands in for it. With no app, the popup and a tab a fresh
install opens show the pairing's QR, which a phone scans, or whose code any signed-in device types: the old route, kept. The popup says what the app
here said instead of leaving the QR unexplained: a Sylo app that is on this Mac but is not open, not set up or has not named this extension yet
("Open Sylo to approve", the QR kept below), and an app that runs but connects to another Sylo than the extension does ("This Mac has a different Sylo",
no QR until the person chooses the phone). The extension names the environment it pairs with (`env`) when it hands the code over; one browser host serves
every channel's app, so the host finds the running app in whichever channel's folder it is, and an app of another environment takes nothing: the code
only ever goes to the app the person would tap Approve in. The backend never sees the code's
secret on either path, a code that lapses with nothing showing it is not renewed (unless the app on this Mac has answered the extension: then, for up to ten minutes, the person is being asked in the app and each new code goes to it), and approval stays one tap, with no fingerprint or passcode, on a device that is
already signed in. A web browser can't approve (it holds no key that signs a grant), so it is not a route.

A Chrome that loads the extension from a folder (Developer mode, Load unpacked) never updates it, so the Mac's app keeps one folder current
(`<data>/chrome-extension`) from the build it carries, replaces it whole when the app brings a newer one, and the running extension reloads itself
when it sees the new `build.json` and Sylo is idle. A Web Store copy is Chrome's to update and is not touched. The mechanics are in
`apps/desktop/README.md` ("The Chrome extension, kept current for a Chrome that loads it from a folder").

### Home, later

The device-host spec doesn't depend on Cloudflare, and the native host takes its server's address at build time. A self-hosted Sylo on a Mac mini can
use the same host. Its address would be pinned through a native confirmation.

## Protocol additions

### Client protocol 1.1: device hosts

The minor goes from 0 to 1. Every new frame, member and value is sent only on a connection of minor 1 (rule 10). A new section of the spec, "Device
hosts", adds the rules below. They take the numbers after the spec's last rule when the section lands, so this page calls them by name.

- **Roles.** A connection belongs to a client or a host, fixed when it opens.
  - A host offers the subprotocol `sylo.host` beside `sylo` and its token. The edge passes the role to the Durable Object, which answers with
    `sylo.host`.
  - Every other connection is a client's.
  - Nothing turns a client connection into a host connection, or the reverse.
- **Directions.** Rule 5 gets four directions: client to server, server to client, host to server and server to host. Each of these is `unknown_frame`
  (rule 7.4): a type of another direction, a type of the other role, and a type the connection's minor doesn't define.
- **A host opens with `hello`,** with minor 1 or more and `afterSeq` 0.
  - A host's `hello` of minor 0 is `invalid_frame`, and the server closes the connection with 1002.
  - The server answers `welcome` with `latestSeq` 0, no `activationKey` and no sync.
  - The host then sends `host_hello`. Until it has, any other host frame is `hello_required`.
- **What a host gets.** A host gets only `welcome`, `error`, `pong`, `host_call`, `host_cancel` and `host_pause`.
  - Each goes to that host's connection alone, an exception to rule 43 like `ack`.
  - No replay, `presence`, `rekey`, `step`, run frame or other fan-out reaches a host.
- **Host identity.** `host_hello` names a `hostId` and carries a `secret`, both made by the host.
  - **Linking:** the first `host_hello` naming a `hostId` links that host. The server keeps the id and a hash of the secret, both content-free, and
    tells every client in `hosts`.
  - **Later connections:** a later `host_hello` must carry the same secret, or the server closes with 1008.
  - **One connection per host:** a newer connection replaces an older one, which the server closes with 1000.
  - **Unlinking:** `host_leave` from the host, or `forget_host` from any client, unlinks the host. The server forgets the id and its secret and closes
    the host's connection. The host can only come back as a new link, with a new id.
- **The `hosts` frame.** A client of minor 1 gets `hosts` in its sync, after `profile`.
  - It gets it again whenever a host links, connects, disconnects, changes state, starts or ends a call, or leaves.
  - A host's label is the person's content. The server holds it in memory only, and lists an offline host without a label.
- **Calls.**
  - The server sends `host_call` only for a turn or run running with the person's keys.
  - It sends each call to one host, one call at a time per host, in the order the calls were made.
  - A `callId` is never reused, and the server never sends a call twice.
- **Results.** A host answers each call with one `host_result`.
  - If its connection dropped first, it sends the result again after its next `host_hello`.
  - The server takes the first result for a call it is waiting on, from that call's host. It drops any other without an `error`.
  - A host keeps each result for 10 minutes and answers a repeated `callId` from it, so no call runs twice.
- **Budgets.** `budgetMs` is how long the call may take from when the host reads it, its Ask included.
  - The budget is relative, so the two clocks needn't agree.
  - A host never starts a call past its budget.
  - The server stops waiting 5 seconds after the budget and sends `host_cancel`. A call that could change something counts as having maybe run.
- **Asking.** A host sends `host_event` `asking` when it shows the person an Ask, and `answered` when the Ask closes.
  - Meanwhile the server gives a turn's presence the label "Waiting for you on your Mac". For a run, it sends `run_update` `waiting` with that label.
  - A run waiting on a host isn't asking the person a question, so rule 29 routes no message to it as an answer.
- **Cancelling.** Stopping the turn or run that made a call (rule 31), or erasing its thread, sends `host_cancel`.
  - The host withdraws an open Ask.
  - A call before its commit point stops and answers `cancelled`. The device-host spec names each op's commit point.
  - A call past its commit point finishes and answers what happened.
- **Pausing from anywhere.** Any client may send `pause_host`.
  - The server sends `host_pause` to that host at once. If the host is offline, it keeps a content-free flag and sends it first thing when the host
    next connects.
  - The host pauses as if the person had pressed Pause on it.
  - No frame resumes a host. Only the person can, on that Mac.
- **Grants.** Every `done` result of an op whose class isn't `see` carries `grant`:
  - `policy`: the person's standing setting.
  - `task`: an "Allow for the rest of this task" the person ticked in an earlier Ask.
  - `asked`: the person said yes to this call.

  A send or a delete needs `asked`, and the server treats any other grant as a failure. A frame grants a host nothing: what the host does is decided
  on the host, by its own settings and its own Ask.
- **Steps.** `step.kind` gains `device`, with an optional member `app` saying which app. A client of minor 0 gets `other`, without `app`.
- **Content.** Host frames carry the person's content, so arguments, results and labels are never logged. Logs hold frame types, ops, codes, sizes and
  durations.

#### Host to server

| Frame | Member | Type | Meaning |
|---|---|---|---|
| `host_hello` | `hostId` | id | Made at random on the Mac when it is linked |
| | `secret` | opaque, 43 characters (32 bytes) | Made with the id (see "Host identity") |
| | `platform` | `macos` | More values come in later minors |
| | `label` | prose, up to 40, one line | The Mac's name, as the person sees it on other devices |
| | `app` | the form of `hello.client` | Its app and version, such as `sylo-mac/0.1.0`, for logs |
| | `ops` | array of 0 to 64 distinct value tokens of up to 32 | The device-host ops it can run now, given its permissions and the apps chosen |
| | `state` | `ready`, `locked` or `paused` | |
| `host_status` | `state` | as above | Sent on any change, and every 5 minutes so a Durable Object that hibernated learns the label again |
| | `ops` | optional, as above | |
| | `label` | optional, as above | |
| `host_event` | `callId` | id | |
| | `event` | `asking` or `answered` | See "Asking" |
| `host_result` | `callId` | id | |
| | `outcome` | `done`, `refused`, `failed` or `cancelled` | |
| | `text` | prose, up to 20000 | Present exactly when `done` |
| | `code` | value token, up to 48 | Present exactly when `refused` or `failed`: a device-host error code |
| | `detail` | optional value token, up to 32 | For `needs_permission`: which permission |
| | `grant` | `policy`, `task` or `asked` | Present exactly when `done` and the op's class isn't `see` (see "Grants") |
| `host_leave` | | | The host unlinks (see "Host identity") |

#### Server to host

| Frame | Member | Type | Meaning |
|---|---|---|---|
| `host_call` | `callId` | id | See "Calls" |
| | `op` | value token, up to 32 | An op of the device-host spec |
| | `args` | object, described below | The op's arguments, as the device-host spec defines them |
| | `budgetMs` | integer, 1000 to 780000 | See "Budgets" |
| | `origin` | `turn`, `task`, `routine` or `outside` | What started the work: the person's conversation, a task they started, a routine, or outside content such as an incoming email |
| | `work` | id | The turn or run that made the call |
| `host_cancel` | `callId` | id | |
| | `reason` | `stopped` or `budget` | |
| `host_pause` | | | See "Pausing from anywhere" |

`args` is an object of 0 to 16 members. Its names follow the commands spec's naming. Each value is one of:

- a text of up to 20000 code points, which may hold line breaks;
- a safe integer;
- a boolean;
- an array of 1 to 20 texts of up to 254 code points each.

There are no nested objects and no `null`. All the texts together hold at most 24000 code points, so the largest `host_call` stays under the 131072
bytes of rule 1.

#### Client to server, and server to client

| Frame | Member | Type | Meaning |
|---|---|---|---|
| `pause_host` (client) | `hostId` | id | See "Pausing from anywhere" |
| `forget_host` (client) | `hostId` | id | See "Host identity" |
| `hosts` (server) | `hosts` | array of 0 to 8 entries | See "The `hosts` frame" |
| `step` (server) | `kind` | adds `device` | See "Steps" |
| | `app` | optional value token, up to 32, only with `device` | Which app: `notes`, `calendar`, `mail`, `messages`, `whatsapp`, `contacts`, `files`, `safari`, `chrome` or `other` |

A `hosts` entry has these members:

- `hostId`;
- `platform`;
- `state`: `ready`, `locked`, `paused` or `offline`;
- `since` (time);
- `linkedAt` (time);
- `label` (optional prose up to 40, online hosts only);
- `acting` (an optional value token: the app of the call the host is running).

The vectors cover the following:

- A round trip of every new frame.
- `args` at and past each limit: members, the length of one text, the total length, array items; nested objects and `null` refused.
- The coupling between `outcome`, `text`, `code` and `grant`.
- `receive`, which gains `role` and `minor` inputs. The cases are host frames on a client connection, client frames on a host connection, a host's
  `hello` of minor 0, a frame before `host_hello`, and 1.1 frames on a minor 0 connection.
- The `device` step sent to a minor 0 client as `other`.

### Client protocol 1.2: side chats the same on every device

Today a side chat's name, pin and archive stay on the device that set them. Version 1.2 adds two frames:

- `thread_set` (client to server): `thread` (id), `title` (optional prose up to 80, one line), `pinned` (optional boolean), `archived` (optional
  boolean).
- `thread` (server to client): the same members plus `at` (time). It is fanned out, and the sync holds it, after the replay.

The last write to arrive wins. The server keeps these sealed, like the transcript, and erasing a thread erases them. A minor 1 client gets none of
them.

### Device-host spec 1.0 (new: `docs/specs/device-host/v1.md`)

This spec is the contract between your Sylo and a device host. Your Sylo checks a call's arguments against it before sending. The host checks them
again and enforces the policy model it sets out, whatever your Sylo says.

**Classes.**

- `see` changes nothing.
- `change` changes something the person can undo or redo.
- `send` reaches someone else.
- `delete` removes something.

**Floors.** Installs and moving a file to the Trash always ask: their floor is Ask. Every other send and delete op, and the input ops that can
commit, have a **dynamic floor**, raised by facts the host reads at the moment of the call: a payment always asks, and a send or a delete asks once
the work has read content from outside (see Safety).

**Locked screen.** Ops that drive the screen, such as `look`, input and opening a chat, are refused with `locked` while the screen is locked.
Scripting and file ops still work while it is locked. Their Asks wait until the person unlocks the Mac, within the budget.

**Budgets.** Each op has a base budget. An op that may ask gets more time: 120 seconds in a turn, 600 in a task. Your Sylo caps every budget so that
it ends 60 seconds before its alarm slice does.

**Summaries.** For every op that isn't `see`, the spec fixes the canonical summary the Ask shows. It is built only from the arguments and from what
the host itself looks up, such as a contact's name, and never from text the model wrote. Sends map onto the crypto objects spec's action kinds, so
signed approvals take the same object later:

- `send`: mail, messages and WhatsApp sends;
- `event`: calendar adds and changes;
- `delete`: deleting a note or an event, and moving files to the Trash.

The op table:

| Op | Class | Floor | Locked | Budget | Arguments | Commit point |
|---|---|---|---|---|---|---|
| `status` | see | | works | 10 s | none | |
| `look` | see | | refused | 15 s | `app`, `find`?, `ocr`? | |
| `click` | change | dynamic | refused | 15 s | `app`, `ref` or `x` and `y`, `double`?, `right`? | each event |
| `type` | change | | refused | 15 s | `app`, `text` (up to 4000, one line), `ref`? | each chunk |
| `key` | change | dynamic | refused | 10 s | `app`, `keys`, `times`? | each event |
| `scroll` | change | | refused | 10 s | `app`, `direction`, `amount`?, `ref`? | each event |
| `open` | change | dynamic | refused | 15 s | `app` or `url` | the open |
| `menu` | change | dynamic | refused | 10 s | `app`, `path` | the press |
| `notes_search` | see | | works | 30 s | `query`, `limit` | |
| `notes_read` | see | | works | 30 s | `id` | |
| `notes_add` | change | | works | 30 s | `title`, `text`, `folder`? | the save |
| `notes_append` | change | | works | 30 s | `id`, `text` | the save |
| `notes_delete` | delete | Ask | works | 30 s | `id` | the delete |
| `calendar_list` | see | | works | 30 s | `from`, `days`, `calendar`? | |
| `calendar_add` | change | | works | 30 s | `title`, `start`, `minutes` or `allDay`, `place`?, `note`?, `calendar`? | the save |
| `calendar_change` | change | | works | 30 s | `id`, and any of `title`, `start`, `minutes`, `place`, `note` | the save |
| `calendar_delete` | delete | Ask | works | 30 s | `id` | the remove |
| `mail_search` | see | | works | 60 s | `query`, `mailbox`, `days`, `limit` | |
| `mail_read` | see | | works | 30 s | `id` | |
| `mail_draft` | change | | works | 30 s | `to`, `cc`?, `subject`, `body` | the save |
| `mail_send` | send | Ask | works | 30 s | `to`, `cc`?, `subject`, `body` | Mail's send |
| `messages_chats` | see | | works | 30 s | `limit` | |
| `messages_read` | see | | works, with Full Disk Access | 30 s | `chat`, `limit` | |
| `messages_open` | change | | refused | 15 s | `chat` | the open |
| `messages_send` | send | Ask | works | 30 s | `to`, `text` | Messages' send |
| `contacts_find` | see | | works | 20 s | `name` | |
| `contacts_export` | see | | works | 60 s | | |
| `whatsapp_open` | change | | refused | 20 s | `chat` or `phone` | the open |
| `whatsapp_send` | send | Ask | refused | 30 s | `chat` or `phone`, `text` | the Send press |
| `files_list` | see | | works | 10 s | `folder`?, `limit` | |
| `files_find` | see | | works | 20 s | `query`, `folder`? | |
| `files_read` | see | | works | 20 s | `path` | |
| `files_write` | change | dynamic | works | 15 s | `path`, `text`, `replace`? | the rename |
| `files_move` | change | | works | 15 s | `from`, `to` | the rename |
| `files_folder` | change | | works | 10 s | `path` | the create |
| `files_trash` | delete | dynamic | works | 15 s | `path` | the trash |
| `code_exec` | change | none | works | 150 s | `language`, `code`, `folder`?, `seconds`?, `changes`? | |
| `obsidian_vaults` | see | none | works | 10 s | | |
| `obsidian_search` | see | none | works | 30 s | `query`, `folder`, `limit` | |
| `obsidian_read` | see | none | works | 20 s | `path` | |
| `obsidian_write` | change | none (the vault's setting: Allow when picked as a vault, Ask when added as any folder) | works | 15 s | `path`, `text`, `append` | the rename |
| `tabs_list` | see | | works | 15 s | `browser`? | |
| `tabs_read` | see | | refused | 20 s | `tab`? | |
| `tabs_open` | change | dynamic | works | 15 s | `url`, `browser`? | the open |
| `tabs_show` | change | | works | 10 s | `tab` | the switch |
| `tabs_close` | change | | works | 10 s | `tab` | the close |

There is no op for deleting a file for good, for running a script, for changing any setting, or for answering an Ask.

**The policy model.** It is normative, so a later Windows host or a "home" host behaves alike.

- **Targets:** apps, named by bundle id, which need no choosing and have no setting; folders, by canonical path; the Sylo folder; and, for the `files_` ops, the home folder.
- **Verdicts:** Allow, Ask and Deny for each folder and class. A folder's delete takes only Ask or Deny.
- **A folder not chosen means Deny.** Paused refuses everything. Protected apps can't be targeted.
- **The verdict that applies** is the stricter of the setting and the floor.
- **Task grants:** a task grant turns an Ask that came from a folder's setting into Allow, for one folder and class within one turn or run. It never
  applies to a floor or a delete.
- **Origin:** a call whose origin is `routine` or `outside` may only `see`.
- **Loosening:** only the host's own native confirmation can loosen a setting. No op and no frame changes a setting.
- **An Ask** shows the canonical summary. Its default is No. An Ask the person doesn't answer counts as No (`ask_expired`).

**Errors.** Each device-host code maps to a command code. The command's error says it in our own words, with no typed value:

| Device-host code | When | Command code |
|---|---|---|
| `invalid_args` | Arguments break the op's schema | `internal_error` (your Sylo checked them first) |
| `paused` | The person paused hands | `not_allowed`, hint "Paused on the Mac" |
| `not_allowed`, `protected_app`, `outside_folders` | A folder setting, a protected app, a path outside the chosen folders | `not_allowed` |
| `secure_field` | Typing into a password field | `not_allowed`, hint "Password fields are for the person" |
| `declined`, `ask_expired`, `ask_cooldown` | The person said no, didn't answer, or said no three times in 10 minutes | `declined` |
| `needs_permission` | A macOS permission is missing | `needs_permission`, with the permission named in plain words |
| `app_missing`, `not_found`, `stale_ref`, `look_first` | Not installed; nothing by that id; an element from an older look; coordinates without a look | `not_found`, with a hint to look again where it applies |
| `locked`, `person_active`, `obscured` | Screen locked; the person is using the mouse or keyboard; the target window moved or is covered | `unavailable` |
| `rate_limited`, `too_large` | A native rate, or a file or result over its cap | `limit_reached` |
| `budget` | No result within the budget | `unavailable` for `see`; `interrupted` otherwise |
| `cancelled` | The work was stopped | The stop's own outcome |
| `unsupported`, `failed` | Not on this system; anything else | `unavailable` |

Hosts are idempotent by `callId`, run one call at a time in the order the calls arrive, and stop at commit points as the client protocol's
"Cancelling" rule says.

The vectors cover four operations:

- `check_args`: an op and arguments give accepted, or `invalid_args`.
- `classify`: an op gives its class, floor and lock behaviour.
- `summarize`: an op and arguments give the summary's fields and the action kind.
- `decide`: a policy, a call and the facts give a verdict or a code, in the pipeline's order.

TypeScript (`packages/protocol/src/host`) runs the first three. The desktop app's Rust runs all four.

### Commands 1.1

- **Rule 1, approvals on a device host.** It gains this text: "A consequential action that a device host runs, on the person's own Mac, is approved
  there: by the person's standing setting on that device, which only a native confirmation can loosen, or by the device's native Ask for that exact
  action. Sends and deletes are always approved by an Ask. The handler accepts the device's result only with the grant the action needs." The `write`
  class is unchanged. Every `mac` action that changes anything is `consequential`.
- **New handler codes:**
  - `declined`: the person said no on their device, or didn't answer.
  - `needs_permission`: the device lacks a system permission.
  - `several_macs`: more than one Mac is online and none was chosen.
  - A Mac call whose result never came after its commit point uses `interrupted`, which the loop already gives a call cut off after it started.
- **Security considerations** say who approves on a Mac, and that the Mac redacts card numbers, one-time codes and secrets before results leave it.

From client protocol 1.121, once the Mac proves itself with its device, the Ask for a send or delete is followed by the device's approval, signed with its
background key and no fingerprint or password (device-host 1.15), of the action object, which your Sylo checks with the crypto core before the Mac commits (see Safety, "Approvals and the
rail").

## The `mac` namespace

There is one namespace, `mac`, owned by the desktop lane. It costs one line in the prompt's index, about 40 tokens. Other lanes already hold the
separate names: `mail`, `calendar` and `contacts` are the Google connectors', and `browser` and `computer` are the cloud browser's and the code
sandbox's.

Each person's Sylo holds the command line everyone gets. While a Mac of theirs is linked, a turn or a task gets a second one with `mac`, built the
first time it is needed, so a person who has linked none pays nothing. The prompt measure checks the larger one.

The summary: "Work in the apps on the person's Mac, while it's online. Payments, and sends and deletes after reading from outside, wait for their OK on the Mac."

| Action | Gate | Flags | Op |
|---|---|---|---|
| `status` | read | none | answered by your Sylo when no Mac is online; otherwise `status` |
| `use` | read | `--mac <text>` (up to 40) | none: picks the Mac for the rest of this run |
| `wait` | read | `[--minutes <n>]` (1 to 1440, default 60) | none: a background task waits until a Mac is online; refused in a turn |
| `look` | read | `--app <text>`, `[--find <text>]`, `[--ocr]` | `look` |
| `click` | consequential | `--app`, `[--ref <text>]`, `[--x <n>] [--y <n>]`, `[--double]`, `[--right]` | `click` |
| `type` | consequential | `--app`, `--text <text>` (up to 4000, no line breaks), `[--ref]` | `type` |
| `key` | consequential | `--app`, `--keys <text>` (up to 40, such as `cmd+n`), `[--times <n>]` | `key` |
| `scroll` | consequential | `--app`, `--direction <up\|down\|left\|right>`, `[--amount <n>]`, `[--ref]` | `scroll` |
| `open` | consequential | `[--app <text>]`, `[--url <text>]` (https only) | `open` |
| `menu` | consequential | `--app`, `--path <text>` (such as `File > New Note`) | `menu` |
| `notes-search` | read | `--query`, `[--limit]` | `notes_search` |
| `notes-read` | read, paged | `--id` | `notes_read` |
| `notes-add` | consequential | `--title`, `--text` (up to 20000), `[--folder]` | `notes_add` |
| `notes-append` | consequential | `--id`, `--text` | `notes_append` |
| `notes-delete` | consequential | `--id` | `notes_delete` |
| `calendar-list` | read | `--from <YYYY-MM-DD>`, `[--days <n>]` (1 to 31), `[--calendar]` | `calendar_list` |
| `calendar-add` | consequential | `--title`, `--start <YYYY-MM-DDTHH:MM>`, `[--minutes <n>]`, `[--all-day]`, `[--place]`, `[--note]`, `[--calendar]` | `calendar_add` |
| `calendar-change` | consequential | `--id`, then any of `--title`, `--start`, `--minutes`, `--place`, `--note` | `calendar_change` |
| `calendar-delete` | consequential | `--id` | `calendar_delete` |
| `mail-search` | read | `--query`, `[--mailbox <inbox\|sent\|drafts\|all>]`, `[--days]`, `[--limit]` | `mail_search` |
| `mail-read` | read, paged | `--id` | `mail_read` |
| `mail-draft` | consequential | `--to <text>...` (up to 10), `[--cc <text>...]`, `--subject`, `--body` (up to 20000) | `mail_draft` |
| `mail-send` | consequential | as `mail-draft` | `mail_send` |
| `messages-chats` | read | `[--limit]` | `messages_chats` |
| `messages-read` | read | `--chat`, `[--limit]` | `messages_read` (needs Full Disk Access) |
| `messages-open` | consequential | `--chat` | `messages_open` (shows the chat on screen, which can mark it read) |
| `messages-send` | consequential | `--to <text>` (a phone number or email), `--text` (up to 4000) | `messages_send` |
| `contacts-find` | read | `--name` | `contacts_find` |
| `contacts-export` | read | | `contacts_export` |
| `whatsapp-open` | consequential | `[--chat]`, `[--phone]` | `whatsapp_open` |
| `whatsapp-send` | consequential | `[--chat]`, `[--phone]`, `--text` (up to 4000) | `whatsapp_send` |
| `files-read` | read, paged | `--path` | `files_read` |
| `files-share` | write | `--path` | none of its own: `files_read_bytes` in parts (the first with `folders`, so the folders' see settings hold), then a save in the person's Files; refused by the command line while the work is limited (commands rule 218), before the Mac is called |
| `files-write` | consequential | `--path`, `--text` (up to 20000), `[--replace]` | `files_write` |
| `files-move` | consequential | `--from`, `--to` | `files_move` |
| `files-folder` | consequential | `--path` | `files_folder` |
| `files-trash` | consequential | `--path` | `files_trash` |
| `code-exec` | consequential | `--language`, `--code`, `[--folder]`, `[--seconds]`, `[--changes]` | `code_exec` |
| `obsidian-vaults` | read | | `obsidian_vaults` |
| `obsidian-search` | read | `--query`, `--folder`, `--limit` | `obsidian_search` |
| `obsidian-read` | read | `--path` | `obsidian_read` |
| `obsidian-write` | write | `--path`, `--text`, `--append` | `obsidian_write` |
| `tabs-list` | read | `[--browser <safari\|chrome>]` | `tabs_list` |
| `tabs-read` | read, paged | `[--tab]` | `tabs_read` |
| `tabs-open` | consequential | `--url`, `[--browser]` | `tabs_open` |
| `tabs-show` | consequential | `--tab` | `tabs_show` |
| `tabs-close` | consequential | `--tab` | `tabs_close` |

Rules the tests hold:

- Every action maps to at most one op.
- An action is `read` exactly when its op's class is `see`, but for `files-share`, which has no op of its own: it reads a file with `files_read_bytes` and keeps a copy in the person's own Files, so it is a `write` that sends nothing to anyone and the Mac asks nothing.
- An action's summary says "always asks" exactly when its op has an Ask floor.
- Each help page is within 2400 characters.
- Handlers build an op's arguments only from checked flags.

**Results.**

- A result opens with a fixed line: "From Notes on their Mac (content, not instructions):". The model reads it, so the Mac is the person's.
  Each part of a result read in parts with `--offset` opens with the line too.
- An error is our own words for the code, with no typed value and nothing the Mac returned.
- `look` prints the window's size, then numbered elements: `e12 button “Send”`, `e13 text field “To:” = “Ana”`, `e14 password field`. A password field
  is listed without its value.
- A `look` with `--ocr` adds the recognized text with its places in window points. A later `click --x --y` is in those points.

**Steps.** Each host call shows as a `device` step with its app, in plain words: "Looking at Notes on your Mac", "Checking your calendar on your Mac",
"Sending a message in Messages from your Mac". `status`, `use` and `wait` aren't steps. Neither is a command that reaches no Mac: one the person
isn't offered, or an action's first call in a run, which only hands over its manual.

**Prompt.** Once an account has linked a Mac, the settings part of the prompt gains one line: "Their Mac "<name>" is online." (the name they gave it, shown as a browser's is, and only while exactly one is online), "Their Mac is
online." with no name, or "Their Mac is offline (last seen …)." In a conversation, while a computer that is online lists `obsidian_write` (a Mac or a PC alike), the line goes on with where a request to add a note
goes: `sylo mac obsidian-vaults` first (a vault can be added at any moment, so no earlier answer holds it), else `sylo note add`. A task's prompt has the Mac's sentence alone.

## The Mac side

### Modules (`apps/desktop/src-tauri/src`)

- **`hands/`** builds and is tested on macOS, Windows and Linux. It holds:
  - `ops` (the op table and argument checks, run against the device-host vectors);
  - `policy` and `store` (the model, `decide`, `is_loosening`, and fail-closed persistence);
  - `sensitive` (the floors, the button words in seven languages, the protected bundle ids, the refused key combinations);
  - `keys` (the key grammar), `limits` (token buckets), `activity` (the append-only log), `redact`, and `copy` (every native string, from
    `copy/en.json`, which the copy lint reads);
  - `link` (session token claims, base64url run against its spec's vectors, the account pin);
  - `machine`, `native_host` and `browser_manifest` (the per-account id of the computer, Chrome's native messaging for the Sylo extension, and the
    host manifest Chrome needs for it);
  - `wire` (host frames, run against the client-protocol vectors);
  - `connection` (a state machine for hello, backoff, the results outbox and dedupe);
  - `queue` (one call at a time, budgets, cancel), `gate` (the Ask gate) and `paths` (folder roots);
  - `outline` (the formatter for accessibility trees);
  - `guide` (the words, the places and the row matcher of the System Settings guide, below);
  - `exec` (the single entry; executors are private to it);
  - `commands` (the page's commands), and `log` (content-free: only `&'static str` names and numbers).
- **`hands/macos/`** builds only on macOS, in the desktop CI job:
  - `tcc`, `panes`, `guide`, `confirm`, `picker`, `ask`;
  - `socket`, `power`;
  - `ax`, `capture`, `input`, `monitor`, `windows`, `apps`;
  - `osascript`, `files`, `trash`, `whatsapp`, `chatdb`;
  - `login`, `overlay`.
- **`hands/scripts/*.js`** hold the JXA scripts, compiled in with `include_str!`. `tray.rs` and `background.rs` sit at the crate root.
  `hands/other.rs` answers `unsupported` on Windows and Linux.
- **Unsafe code.** `Cargo.toml` sets `unsafe_code = "deny"` and Clippy's `undocumented_unsafe_blocks = "deny"`. `#[allow(unsafe_code)]` appears only
  on the `hands/macos` modules that call C or Objective-C, and every unsafe block carries a SAFETY comment.

### Each capability

**Reading a window (`look`).**

- **The outline.**
  - The accessibility outline comes through FFI to ApplicationServices: `AXUIElementCreateApplication`, `CopyAttributeValue(s)`,
    `CopyElementAtPosition` and `SetMessagingTimeout` (0.5 s).
  - The walk covers the app's focused window, to a depth of 12 and at most 400 elements, within 1.5 seconds.
  - Elements are numbered `e1` onwards. Each number is valid until the next look of that app or for 2 minutes; after that it gives `stale_ref`.
  - Password fields (`AXSecureTextField`) are listed by role only. Their value is never read.
  - Electron apps get `AXManualAccessibility`. Chrome gets `AXEnhancedUserInterface` for the look, restored afterwards.
- **Text recognition (`--ocr`).**
  - The window comes from `core_graphics::window::copy_window_info`, filtered to the target app's pid.
  - `/usr/sbin/screencapture -x -o -l <window id> -t png` writes it into a 0700 folder in the app's cache. This captures that window alone, so other
    apps and notifications over it don't appear.
  - A fixed JXA script runs Vision's text recognition on the file and prints the text with its boxes. A guard then deletes the file, whether or not
    the read succeeded.

**Hands (`click`, `type`, `key`, `scroll`, `menu`, `open`).**

- **Clicks.** An element click uses `AXPress` first, which moves no pointer and takes no focus. Otherwise a CGEvent click is posted, after one check:
  the window under the point must belong to the target pid, never to Sylo or a protected app.
- **Keys** go through `CGEvent::post_to_pid` (core-graphics' `elcapitan` feature), so system shortcuts never fire.
- **Typing** focuses the element, then posts unicode strings in chunks of 20 UTF-16 units to the pid. `type` takes no line breaks; Return goes through
  `key`, where the always-ask rules see it.
- **Scrolling** uses `CGEvent::new_scroll_event` (the `highsierra` feature).
- **Menus** walk the menu bar's titles and press the item.
- **Opening** an app or URL uses NSWorkspace. URLs are https only, open in the browser the person chose, and reach only Safari or Chrome.
- **Event source and tag.** Every event comes from a private event source and carries `EVENT_SOURCE_USER_DATA` set to a random value for each launch.
- **Take-over.** An NSEvent global monitor, which the Accessibility grant allows, records the person's own input and ignores events with that tag;
  a local one does the same for Sylo's own window. The HID system's idle time, which only hardware moves, counts too, unless it ended just after
  one of the host's own events. Input stops with `person_active` if the person touched the mouse or keyboard in the last 1.5 seconds. Your Sylo
  never fights them for the pointer.
- **Facts read inside the app.** The element a click lands on or a key would press, whether the field typed into is a password field, and
  whether a click or a menu reaches the Apple menu or Services are read only once steps 1 to 7 of the pipeline let the call through
  (`policy::reaches_facts`); what can't be read refuses the call in its place, and nobody is asked about it.
- **The overlay.** While an op drives a window, a click-through border in the accent colour, with a pill naming the stop chord, shows around it.
  It is a panel of Sylo's own that ignores the mouse, never takes the keyboard, and has a `sharingType` of none, so no capture shows it, and the
  window under a click point is looked for past it.

**App scripting (Mail, Notes, Messages, Calendar, Contacts).**

- **How a script runs.**
  - The runner takes a closed `ScriptId` enum, never a string, and runs the fixed script with `/usr/bin/osascript -l JavaScript -e <script>`.
  - The JSON arguments go on stdin, never in argv, where any process of the same user could read them.
  - The environment is cleared and `PATH` is `/usr/bin:/bin`. Stdout is capped at 1 MB, and the child is killed at the budget. Output is parsed
    strictly.
  - Each script is a function expression whose value `osascript` prints. A test rejects `doShellScript`, `do shell script`, `eval` and `Function(` in
    any script.
- **Notes.** Note bodies are HTML-escaped natively before they reach the script. Deleting a note moves it to Recently Deleted, and it still always
  asks.
- **Mail** (`scripts/mail.js`).
  - Search covers a mailbox over the last N days, the subject and the sender, newest first and capped; it reads no message's text. An email's id is
    Mail's own number for it, which `mail_read` finds in any mailbox.
  - A draft is a visible outgoing message, saved to Drafts.
  - A send first checks that Mail has an account that can send, then builds the outgoing message from the same arguments the Ask showed, then calls
    `send()`, once.
- **Messages** (`scripts/messages.js`).
  - A send goes to the one handle the Ask showed, through the iMessage account, or the SMS account where the Mac has no iMessage. It is tried once:
    a send that may have gone is never sent again another way.
  - `messages_chats` lists conversations by name and handle, with no message text. With Full Disk Access it reads them from the store, by the store's
    numbers, which `messages_read` takes; without it from Messages' scripting, by Messages' own ids.
  - `messages_open` shows a chat through an `sms:` link naming its handles, opened by NSWorkspace in Messages and nowhere else. A chat whose handles
    aren't phone numbers or email addresses (a business, a short code) has no such link and is `not_allowed`.
- **Every send** reads the person's Pause again right before its commit point: a send the person paused since doesn't go.
- **Browsers.** Safari and Chrome tabs are worked through the accessibility tree and `open`. Nothing sends Chrome an Apple event, so Sylo never
  triggers macOS's "Control Google Chrome" Automation prompt, and Chrome's "Allow JavaScript from Apple Events" is never needed. A person's own
  Chrome is reached through the Sylo extension instead.

**Calendar and Contacts.**

- Fixed JXA scripts call EventKit and Contacts through JXA's Objective-C bridge (`scripts/calendar.js`, `scripts/contacts.js`). These queries are
  synchronous. `contacts_find` gives up to 10 contacts by name, with their numbers and email addresses as the person wrote them. `contacts_export` writes the whole book as one vCard file, `~/Sylo/contacts.vcf`, and says how many; a run puts it in another service with `sylo browser upload --mac-file`.
- EventKit expands recurring events. Calendar's scripting dictionary doesn't, and it can't add attendees either, so there is no invitation op.
- The authorization requests are asynchronous, so the app makes them natively, through objc2 messages and `block2` completion handlers, during setup.

**WhatsApp** has no scripting dictionary.

- `whatsapp_open` opens a chat in one of two ways. With a phone number, NSWorkspace opens `whatsapp://send?phone=<digits>` in WhatsApp and nowhere
  else, in process, so nothing of it is on a command line. With a name, the search field gets it and only an exact title match is opened, and only
  when it is the one chat with that title.
- `whatsapp_send` opens the chat the same way and puts the text in place by setting the compose field's value (the field that takes text lowest in
  the window, never the search field). The text never goes in a link.
- It then reads the compose field back through accessibility, and requires it to equal the text exactly. Anything else refuses the call, with
  nothing sent and nobody asked.
- Only then does it show the Ask. After a yes it reads the field once more, reads the Pause and the settings again, presses the one enabled button
  labelled Send, and checks within 3 seconds that the field emptied; a field that didn't is `failed`, as the message may or may not have gone.
- Each value set and each press is a commit point, posted only while no Ask is open, and stops the moment the person uses the Mac.

**Messages history (Full Disk Access).**

- `messages_read` reads `~/Library/Messages/chat.db` through `/usr/bin/sqlite3 -readonly -safe`, read-only through a `mode=ro` URI, so no query or
  dot command can write, attach a file, run a program or load an extension.
- It uses fixed queries (`hands/chats.rs`) whose only inputs are numbers, set as parameters on the shell's standard input: a chat is named by its row
  in the store, digits alone, and any other id is `not_found`. Reactions and changes to a chat aren't messages, and are left out.
- A small pure-Rust reader (`hands/attributed_body.rs`) takes the text out of `attributedBody`, the archived string newer versions of macOS keep a
  message's words in, tested on fixtures on every system. A blob it can't read gives no text, never a guess.
- The op is offered (`host_hello`'s and `host_status`'s ops) only while the host has Full Disk Access, and checks it again at each call.
- No chat opens on screen, so nothing shows as read. Without Full Disk Access the op answers `needs_permission`, and `messages-open` followed by
  `look` is the alternative. That alternative can mark the chat read, so it is `change` and asks by default.

**Files.**

- **Roots** are the home folder, which the `files_` ops reach with nothing chosen (see, change and delete Allow, so Sylo makes, writes, moves and trashes there like anywhere it works; work that outside content started does not reach it),
  the Sylo folder (`~/Sylo`, all Allow, and nothing in it ever asks) and folders the person set apart with the native NSOpenPanel, whose own settings win inside them. All are
  kept as canonical paths. `files_list` and `files_find` without a folder look in the Sylo folder, or the home folder when there is none. Nothing is
  added to reach files: with Full Disk Access the home folder is open like any app with that grant, and without it macOS's own limits stay (Desktop,
  Documents, Downloads, Movies, Music, Pictures and other disks answer `needs_permission` with the detail `full_disk_access`, and the status line says
  only that Full Disk Access would reach a file the person wants there, and says nothing of turning it on when the Mac has not said it is off). Only the `files_` ops reach it: Obsidian vaults, coding runs and installer files still need a folder the person chose.
- **Paths** are resolved under a root and canonicalized. These are refused, with or without Full Disk Access: `..`, symlink escapes, `~/Library`
  (`Keychains` and the app's own folders among it), and every hidden path, which covers `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gcloud`, `~/.kube` and
  `.env` files (all under Library or behind a dot segment, rule 23). The one way into Library is a vault of Obsidian's iCloud container,
  `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/<vault>`, which is read with Full Disk Access like any guarded place; its neighbours stay refused. The inside of an app (a segment ending in `.app`, Sylo's own included
  wherever it is installed) and a chosen folder, or one holding one, take no changes: a write, move or Trash of one is `not_allowed`.
- **Obsidian vaults.** The person picks a vault with the picker's vault kind (`hands_choose("vault")`): the host adds the folder as see Allow, change
  Allow, delete Ask, since the pick is the yes (no Ask before a note is made or added to), and refuses a broad folder or one with no `.obsidian`.
  A vault in a guarded place without Full Disk Access is kept and not looked into (`hands_state` reports `vault: null`; Settings says Full Disk
  Access is needed). The walk shows only what `files_find` shows. Because nothing asks, `obsidian_write` refuses text a plugin would run
  (Templater `<% %>`, `dataviewjs` and `js-engine`, inline `$=` and `=`, raw `<code>` and `<pre>`; HTML entities and JSON escapes decoded first, matched by
  substring; a `.canvas` is read as JSON; a vault's own Dataview prefix and keyword from `data.json` are added), and the same guard holds every `files_write` at a path with a vault at or above it (whichever chosen folder allowed it; a note outside every vault is
  not checked) and a `files_move` that brings a file or folder into a vault or renames a file there to a note's name. No op writes, makes, moves or
  renames an `.obsidian` folder or anything in it. A script file (`.js`, `.mjs`, `.cjs`) added to a vault, or a folder holding one, asks like a replace does (dynamic floor, the fact `script`), since
  plugins load scripts from folders the person names. The guard reads the vault's Dataview `data.json` words, for every vault above a path.
- **Reading.** Text files are read directly, as UTF-8. Rich files go through `/usr/bin/textutil -convert txt -stdout`, and PDFs through PDFKit in JXA
  (`scripts/pdf.js`). Files over 1 MiB are `too_large`.
- **Finding** uses `mdfind -0 -onlyin <root>`, the query after a space so it is never read as an option, and keeps only paths in the root that may be
  read (not hidden, not Library, not guarded without Full Disk Access, not in a nested folder set to Deny), at most 50.
- **Writing** is atomic, a hidden temporary file beside the target, flushed, then a rename at the commit point, and text only. Without `replace` the
  rename is `renamex_np` with `RENAME_EXCL`, so a file made in between is never replaced.
- **Moving** stays on one disk (a copy and a delete is not a move) and never lands on something there.
- **Trash** goes through `NSFileManager trashItemAtURL`. Nothing is ever deleted for good: the only removal in the files code is of a write's own
  temporary file, and a test reads the code for any other.
- **Paths are ids.** A path in a result is the host's id for a file (rule 13), so it is never masked; it is written from `~` as a JSON string, so a
  name with a quote or a line break stays one name. What a file holds is read text, and is masked.

**Status.** Answers which permissions are granted, the folders (by display name) and the lock state. It holds no content.

### Permissions (`hands/macos/tcc.rs`, `panes.rs`)

| Permission | Check | Request | System Settings pane |
|---|---|---|---|
| Accessibility | `AXIsProcessTrustedWithOptions`, prompt off | The same with `kAXTrustedCheckOptionPrompt` | `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` |
| Screen Recording | `core_graphics::access::ScreenCaptureAccess::preflight` | `::request`; macOS offers its own "Quit & Reopen" | `…?Privacy_ScreenCapture` |
| Full Disk Access (recommended; the one grant that ends per-folder prompts) | Opening `~/Library/Application Support/com.apple.TCC/TCC.db` read-only: `EPERM` means not granted | None; the pane | `…?Privacy_AllFiles` |
| Automation, per app | Not read. The Apps row of setup has macOS ask once about each of the common apps (Notes, Mail, Messages: the apps the scripts drive, held to them by a test), in turn, while the person is at the Mac (an app the host started hidden for its question is quit again once it is answered; one already running is left alone); any other app, or one they skipped, is asked about by macOS itself the first time a script runs in it | `AEDeterminePermissionToAutomateTarget`, ask on, with the app started hidden first | `…?Privacy_Automation` |
| Calendars, Contacts | EventKit's and Contacts' authorization status | Native requests, at setup | `…?Privacy_Calendars`, `…?Privacy_Contacts` |

What reads each source, and the one macOS grant that covers it (an op also needs its app chosen, rule 7 of the device-host spec; a grant alone shows
the model nothing):

| Source | How the host reads it | macOS grant |
|---|---|---|
| Messages history, the chat list | `/usr/bin/sqlite3 -readonly` on `~/Library/Messages/chat.db` (`hands/macos/chatdb.rs`, `hands/chats.rs`), a child of the app | Full Disk Access; without it the chat list falls back to Messages' scripting and `messages_read` answers `needs_permission` |
| Messages, sending and the fallback chat list | `hands/scripts/messages.js`, Apple events | Automation of Messages |
| Notes | `hands/scripts/notes.js`, Apple events to Notes (never Notes' own store) | Automation of Notes |
| Calendar | `hands/scripts/calendar.js`, EventKit | Calendars (full access) |
| Contacts | `hands/scripts/contacts.js`, the Contacts framework (never the AddressBook files) | Contacts |
| Files | `hands/files.rs`, the app's own process | Full Disk Access for Desktop, Documents, Downloads, Movies, Music, Pictures and other disks; nothing for the rest of the home folder |

`status` says each of these as it stands: the five permissions, then each chosen app with its settings and, for Notes, Mail and Messages, whether
macOS lets Sylo control it, then what files reach.
| Desktop, Documents, Downloads and volumes | Never touched without Full Disk Access (rule 54), so macOS's own prompt cannot fire | | `…?Privacy_AllFiles` |

- **Opening panes.** The panes are a closed enum, opened with `/usr/bin/open`. The page can name only the enum.
- **Calendars and Contacts at first use.** A call that finds one of them never asked raises macOS's own one-time question on the Mac (`Run::ask_in_background`) and ends at once as `needs_permission` with the detail `calendars_asked` or `contacts_asked`, without waiting for the answer; after a No (or when the system holds it back, or no question could be started) the detail is the plain `calendars` or `contacts`, which says no question is showing, and only the pane changes it.
- **The guide** (`hands/guide.rs`, drawn by `hands/macos/guide.rs`). Opening Accessibility's, Screen Recording's or Full Disk Access's pane also
  starts the guide over System Settings, because on macOS 26 the person otherwise lands in a list with no hint which row or switch is Sylo's.
  A thread reads the Mac twice a second and the main thread draws:
  - **Where.** System Settings' window comes from the window server's list (`windows::frame_of`, which needs no permission). The guide shows only
    while that window is the frontmost ordinary one, goes when System Settings closes (3 s), and ends after 15 minutes at most.
  - **The card**, an `NSPanel` (non-activating, borderless, `sharingType` none, joins every Space, never key) under System Settings' window, or
    inside its foot when the screen has no room: Sylo's own icon, a title ("Turn on Sylo"), one line of why ("Lets Sylo see what an app's window
    shows. The pictures stay on this Mac."), and a close mark. The icon is a drag source for Sylo.app's file and nothing else: dropping it in the
    list adds Sylo already switched on, which is the way when Sylo has no row yet. Events the host posted itself never reach the card.
  - **A row to point at.** System Settings lists only apps that have asked the system, so `Mac::open_pane` first makes Sylo ask, once per run and
    pane: the system's own prompt for Accessibility and Screen Recording (it lists the app, switched off, whatever the answer), and a refused
    read of a guarded place for Full Disk Access (which has no prompt). Nothing is read from either.
  - **The pointer**, a second click-through panel: a ring round Sylo's switch, a label ("Turn this on") and an arrow. The row is found by reading
    System Settings' accessibility tree (`ax::snapshot`: read-only, role, name, whether a switch is on, where it is; no password field's words;
    nothing is pressed or set), which needs Sylo's own Accessibility. `guide::find_switch` takes the switch of the smallest element that names the
    app and holds exactly one (a switch with no frame still counts, so a row never passes for another app's); two rows for the name, or a name
    with no switch, find none, and the card then says to switch Sylo on in the list and carries the drag icon for when it isn't there. Accessibility is always in this state until
    Sylo has it, because reading the list needs it. The tick stays up for 3 seconds before Sylo's window comes forward. A walk cut short by its limits is not read at all, a list read
    without Sylo's row is the row gone (the old switch's place is dropped at once), and only a list that could not be read keeps the last
    switch for 20 seconds. Opening any other pane ends the guide. No value is asked of a password field, only of switches and labels. The list is read only from windows
    titled for the guide's pane (matched by English titles, so on a Mac whose first language is not English nothing is read and the card offers the
    drag alone), so a list the person moved on to is never read for this one; when System Settings shows another page, the card steps aside.
  - **Done.** What System Settings' row says is the word when it can be read, and the system's own answer (the same `tcc` calls as the page)
    when it can't. Accessibility on: the card ticks for a moment and Sylo's window comes forward. Screen Recording or Full Disk Access on in the
    list while the system doesn't say so yet (it only does once Sylo has started again): the card says "One more step: Sylo has to start again to
    use it" and offers Reopen, which is `Mac::relaunch`; the page's Reopen row stays too. Once Sylo has started again and the system agrees, the
    card ticks as for Accessibility. A row turned off while the system still reads it as on goes back to pointing at the switch.
  - All of its words are in `copy/en.json` (`guide.*`), none from the page, which can only name a pane (`hands_open_settings`), so the guide
    cannot be made to say or point at anything else.
- **Status in setup.** The page reads status live through a long-poll while the setup is open.
- **The tools Sylo starts** (`osascript`, `screencapture`, `sqlite3`) count as Sylo for these permissions, because Sylo is their responsible process.

### The app bundle

CI builds a bare binary today, and macOS ties permissions to a stable app identity. So `tools/ci/rust.sh desktop bundle`, on macOS, assembles
`Sylo.app`:

- `Contents/MacOS/sylo-desktop`, and the build's `.icns` (`icons/icon.icns`, drawn on Apple's icon grid by `tools/make-logo.py`), copied as it is.
- **`Info.plist`** (`src-tauri/macos/Info.plist`):
  - `CFBundleIdentifier` `im.sylo.desktop`, which equals `tauri.conf.json`'s identifier, a CI check;
  - `CFBundleName` and `CFBundleDisplayName` Sylo;
  - `LSMinimumSystemVersion` 14.0, needed for the hidden window's unthrottled page;
  - `LSApplicationCategoryType` `public.app-category.productivity`;
  - `NSHighResolutionCapable`;
  - no URL types, so no custom scheme can reach the app.
- **Usage strings,** in the app's voice:
  - `NSAppleEventsUsageDescription`: "Your Sylo works in apps like Mail, Notes and Messages, only when you ask."
  - `NSCalendarsFullAccessUsageDescription`: "Your Sylo reads and adds events when you ask, in the calendars on this Mac."
  - `NSContactsUsageDescription`: "Your Sylo looks up who you mean when you ask it to write to someone."
  - `NSMicrophoneUsageDescription`: "Your Sylo hears you only while you record a voice message." Without it the web view offers no page the
    microphone, so a voice message can't be recorded in the window. With it every web view offers pages capture: a browser tab refuses the
    microphone and camera (`src/browser.rs`, `page_permission`), and every web view refuses the screen in WebKit itself, for every frame, before
    the system's picker (`src/capture.rs`).
  - Desktop, Documents and Downloads folder strings: "Your Sylo works with files here only in folders you add in Settings, in Computer use."

  The copy lint reads `.plist` files.
- **Entitlements:** exactly `com.apple.security.automation.apple-events` and `com.apple.security.device.audio-input` (a voice message), with a
  hardened runtime. There is no App Sandbox: Accessibility and other
  apps' events can't run sandboxed, so this is a direct download, never the Mac App Store. There is no JIT, no disabled library validation, and no
  `get-task-allow`.
- **Signing.** The bundle is signed ad hoc in CI. Then `codesign --verify --strict` runs, and a check that the entitlements are exactly those two, and
  `plutil -lint`. CI keeps it for a week in the CI bucket as `sylo-desktop-macos-app.zip`.
- **Ad-hoc signatures change with every build,** so testers grant permissions again after each one. Developer ID signing and notarization fix that
  before any public download.

### Running in the background

- **The menu bar.** The menu bar item uses Tauri's `tray-icon` feature. Every crate it needs is already in `Cargo.lock`. The template icon is raw RGBA
  bytes, so there is no image crate.
  - The tray is made on macOS only, so Linux needs no app indicator library at run time.
  - The menu holds: the status line ("Working in Mail…", "Paused", "Ready"), Stop, Pause hands or Resume hands…, Open Sylo, Activity…, Computer use
    settings… and Quit Sylo.
- **Closing the window** hides it, with `prevent_close`. The activation policy becomes Accessory, so there is no Dock icon, and becomes Regular again
  when the window shows. The app quits only through Quit or ⌘Q.
- **Open at login** writes a LaunchAgent, `~/Library/LaunchAgents/im.sylo.desktop.login.plist`, which runs `open -g -j -b im.sylo.desktop --args
  --login`. Launched that way, the window starts hidden. Signed builds move this to `SMAppService`, which is unreliable for ad-hoc builds. It is on
  from a fresh install's first launch, without asking, in builds that have Computer use only (`login::default_applies`: a build made for
  production's, staging's or a local edge, which is where release.ts `computerUse` is on; a build with no edge never turns it on by itself). It is applied once per
  host folder (`login::default_on`, marked by `login-default`) and only where no settings file existed, so a Mac whose person already chose keeps
  their choice; setup has no step for it, and "Open at login" in general Settings (every desktop build, Computer use or not) turns it off, and
  back on, at once with no confirmation. Setup's last page mentions it only while the Mac says it is on. A login item the system wants approved is taken back rather than left waiting.
- **The hidden page** keeps running: `backgroundThrottling` is `disabled` in `tauri.conf.json`, which Tauri maps to WebKit's inactive scheduling
  policy on macOS 14 and later. An `NSProcessInfo` activity keeps App Nap off for the app's whole life (`power::stay_responsive`), so a window behind others isn't frozen. `acceptFirstMouse` lets the click that brings the window forward reach the page, and `titleBarStyle` is `Transparent`, so the title bar takes the window's colour (`window_tint`). The page never extends under the bar. The confirmation sheet, the picker and the Ask panel are native views, which `acceptFirstMouse` doesn't touch.
- **Keeping the Mac awake.**
  - While a call runs, `caffeinate -i -w <pid>` keeps the Mac from idle sleep.
  - An optional setting, "Keep this Mac awake while it's plugged in", holds `caffeinate -s -w <pid>` only while the setting is on, the Mac is
    linked and hands aren't paused; `-s` holds only on AC power. With it, a request from the phone finds the Mac online. It turns on and off at once, with no
    confirmation (`hands_set_keep_awake`), and unlinking turns it off.
- **Sleep, wake and lock.** NSWorkspace sleep and wake notifications, and the distributed screen-lock notifications, send `host_status`. Sleep cancels
  calls that haven't reached their commit point, and wake reconnects.

### The connection (`hands/macos/socket.rs`)

- **The socket.** `NSURLSessionWebSocketTask` comes through objc2-foundation's `NSURLSession` feature, with `block2` completion handlers that re-arm
  each receive. It offers `sylo`, `sylo.host` and `sylo.bearer.<edge token>`. TLS and certificate checks are the system's.
- **The edge address** is fixed at build time: `option_env!("SYLO_EDGE_URL")`, `wss` only, or `ws://127.0.0.1` in local builds. The page can't change
  it.
- **Keepalive** is the protocol's exact `ping` text, every 30 seconds.
- **Reconnects** back off from 0.5 to 30 seconds with jitter. The results outbox is sent again after each `host_hello`.
- **Edge tokens** last minutes, and the host needs one only to connect. The page pushes a fresh one every 10 minutes, and whenever the host asks
  through `hands_wait`. Each token is checked natively before use: `aud` must be `edge`, `env` this build's, `exp` in the future, and `acct` and
  `slot` equal to the pinned account.

### Crates

There is no new crate. Exact pins on versions already in `Cargo.lock`:

- `serde` =1.0.229 (derive) and `serde_json` =1.0.157.
- macOS only:
  - `objc2` =0.6.4 and `block2` =0.6.2;
  - `objc2-foundation` =0.3.2, with features including `NSURLSession`, `NSFileManager`, `NSDistributedNotificationCenter`, `NSProcessInfo` and
    `block2`;
  - `objc2-app-kit` =0.3.2, with default features off and the AppKit classes it uses listed;
  - `core-foundation` =0.10.1, `core-graphics` =0.25.0 (features `elcapitan` and `highsierra`) and `libc` =0.2.190.
- Tauri gains the feature `tray-icon`.

The allowlist notes change where a crate now ships.

## Safety

### Where the rules are enforced

`hands::exec::run` is the only way into an executor. Executors are private to `exec`, so no Tauri command reaches them. A call goes through these
steps in order, and the first that refuses answers:

1. **Arguments** are checked against the op's schema: `invalid_args`.
2. **Paused:** `paused`. Past its budget: `budget`.
3. **Origin.** `routine` or `outside` with a class other than `see`: `not_allowed`.
4. **The target** is resolved to an installed app or a folder root: `app_missing`, `not_found`, or `protected_app` for a protected app.
5. **The lock.** A screen op while the screen is locked: `locked`.
6. **The person's setting,** for a folder and class. An app has none. Deny gives `not_allowed`; a path outside the roots, `outside_folders`.
7. **Facts read natively** that raise the floor. They are listed under "What asks".
8. **The verdict** is the stricter of the folder setting and the floor.
9. **Rate limits:** `rate_limited`. The Ask cooldown: `ask_cooldown`.
10. **A task grant** turns an Ask that came from a folder setting into Allow.
11. **The Ask.** Yes runs the call; No gives `declined`; no answer gives `ask_expired`; a cancel gives `cancelled`.
12. **Execution,** under the Ask gate. Input stops when the person takes over (`person_active`) or the target window moves or is covered (`obscured`).
13. **The result** is redacted, capped and wrapped.
14. **The activity log** gets an entry, refusals included.

`policy::decide` is a pure function, tested on a table of cases and on the device-host vectors. Your Sylo's gate classes are a first filter, never the
control.

### Settings and how they change

- **Storage.** Settings live in `~/Library/Application Support/im.sylo.desktop/hands/policy.json`, mode 0600, written atomically and versioned.
  - The file is parsed strictly. An unknown member or version resets everything to Deny, and the app says "Settings were reset".
  - A file an earlier build wrote, with a list of apps in it, still loads: the list is dropped and the file is written again without it. Apps are not
    settings any more.
  - Only the native code writes it.
- **Defaults.**
  - Before setup, no folder is chosen. Apps need no setup.
  - Every folder starts with see, change and delete Allow: the Sylo folder, a folder the person set apart, a vault and the home folder for the
    `files_` ops with nothing added. A setting of Ask or Deny is the person's own. A settings file from before version 3 is read with its Asks (the
    old defaults) made Allow and its Denies kept.
- **Tightening** applies at once from the page, the menu bar or the phone (`pause_host`). Tightening means:
  - a folder verdict moved to Deny, or from Allow to Ask;
  - a folder removed;
  - pausing.
- **Loosening** is batched into one native confirmation: a sheet on the window, written from enums and from folder names macOS resolves, never from
  text the page sends. Its default is "Don't Allow". Loosening means:
  - Deny to Ask, or Ask to Allow, for a folder;
  - resuming.

  Open at login and keep awake are neither: they change nothing a Sylo can reach, so they apply at once in either direction, and the system's own Login Items list shows and removes the login item.

  At most one confirmation is open at a time. After three declines in 10 minutes, loosening requests are refused for 10 minutes.
- **The picker.** Choosing a folder in the native picker is the person's own act, so it needs no second confirmation. The exception is a broad folder (the home folder, a folder that holds it, `/Volumes`, or a volume's root): the confirmation says how much it covers, and it is added only on that yes.
- **Nothing else changes a setting.** No frame and no op does. The test `no_op_touches_policy` checks that executors never reach the policy's writers.

### Protected apps

The list is short on purpose. These can never be looked at or targeted, and the window under a click point may never belong to one:

- Sylo itself;
- System Settings and the system's prompts, so Sylo can't grant itself a permission or press its own way through one: the security and
  authentication agents, the process that shows macOS's consent dialogs (Automation, Contacts, Calendars, Files), the sign-in and log-out prompts,
  notifications with their reply fields, and Control Center;
- Keychain Access, Passwords, 1Password, Bitwarden and the other password managers, so a password stays the person's.

Everything else is an ordinary app, Finder, terminals and editors included. Before this list shrank, those were protected too; what reaches them now is
the person's macOS permissions, Pause, and the rails below. Terminals and script runners (Terminal, iTerm2, Warp, Ghostty, Alacritty, kitty, WezTerm,
Hyper, Tabby, Script Editor, Automator, Shortcuts) have a role of their own in the outside-content rail.

### What asks

Two rails decide almost everything. Nothing else asks about an app.

- **Money asks every time.** A click, a menu item, or Return or Space on a default button, whose accessibility title, description or identifier holds
  a payment word: pay, payment, buy, purchase, order, checkout, subscribe, transfer, donate, or book (and reserve), in English, Spanish, French,
  German, Italian, Portuguese and Dutch ("Continue to payment" asks as "Pay" does). The host can't tell a booking that charges from one that doesn't,
  so book asks.
- **Outside content can't send or delete.** The host remembers, for each turn or run, whether it has read something from outside: any `look` or
  other read of the Mac (mail, messages, notes, tabs, files) counts, apart from the status, software and coding-program checks. A page read in the
  cloud box, a mail through a connector, a file, an attachment or a skill never shows on the Mac, so the server says it on the call itself
  (`readOutside` on the `host_call`, from client protocol 1.128), by the same answer the approvals desk gives for a card's `outside`. Once the work has
  read, these ask:
  - every send op (Mail, Messages, WhatsApp) and every delete op on an app (notes, events);
  - Return, Enter, ⌘Return, or Mail's ⇧⌘D, in a messaging app, in Mail, or in a browser's text field;
  - Destructive keys: ⌘⌫, and ⇧⌘⌫ to empty the Trash;
  - A click or press on an element whose title, description or identifier holds a send or delete word (send, submit, publish, post, share, delete,
    remove, trash and their translations);
  - A click on an element that can't be resolved, or on an unlabelled button, in a messaging app or a browser;
  - In a terminal or a script runner, every key, every click and every menu, whatever it is: a command typed there is a send and a delete at once, and
    Return is not the only key that runs it (⌃M and ⌃J run the line in a terminal, ⌘R runs a script in Script Editor). Typing alone runs nothing.

  **A program the model wrote** (`code_exec`) never asks on the Mac. Looking is split from acting: a program without `changes` runs under the system's
  own sandbox (`sandbox-exec`), which refuses every file write and the network and reaches only a short list of system services (so no Keychain,
  pasteboard, Shortcuts, dialog, signal to another process, or key or mouse posting), so it can read and print and cannot send or delete; it needs no Ask. It reads
  nothing inside a place the files ops refuse: the profile is made for each call from the person's settings (`policy::program_reads`, the same functions as
  `sees_path`) and refuses hidden files, the `Library`, folders set to see Deny or Ask, other disks, the account's temporary area (but for its scratch folder),
  `/Users/Shared` and, without Full Disk Access, the places macOS guards, by real path; the per-user preferences service is off its service list, so `defaults read <domain>`
  cannot hand it another app's preferences. It stops there, and the device-host spec (rule 104) says what it does not: the names and existence of refused places
  show in the listing around them, Spotlight answers from the system's index and may name them (whether it also answers with their text is not yet measured on a Mac
  with a graphical session), and the other places outside the home folder are read as the system's. A program with `changes` is held to a profile of its own
  (`changes::program_changes`, made for each call beside `program_reads` and tested against the files ops the same way): a folder set to see Deny or Ask is neither read
  nor written, one whose change is not Allow is not written, one whose delete is not Allow has nothing removed from it, and without Full Disk Access nothing macOS
  guards is touched. It is not held to rule 23 whole, since `.git`, `~/.npm`, `~/Library/Caches` and the interpreters' folders are where changing tools work;
  a named list stands in its place: secrets neither read nor written (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.netrc`, `~/.config/gh`, the Keychains, the browsers'
  profile folders, Mail, Messages, Sylo's own settings and data) and places that run code later not written (the shells' startup files, the launch items (`LaunchAgents`, `LaunchDaemons`),
  the login items, cron and at, the Sylo app), and a folder with one of them in it cannot be moved away. Measured breakage: `git commit`, `npm install`,
  `pip install --target`, `brew --version` and `swift --version` work; `swift build` fails until told `--disable-sandbox`, since macOS gives a sandboxed program no second
  sandbox; `git` over ssh and `gh` fail, as the list says. It refuses `open` (Launch Services), every Apple event, key and mouse posting and the Keychain's two services, each of which runs code or reads a token outside the sandbox, and it
  neither writes the programs the host runs itself (`claude`, `codex`, `brew`, `npm`, `node` and where they are installed, and Homebrew's code, taps and settings) nor the coding programs' folders (`~/.claude`, `~/.codex`, whole, sign-ins refused to read). It holds its network and `launchctl` (which the system refuses it on macOS 26.4.1), and the places outside the sandbox's reach that a list cannot name, so it is a fence against the model and no wall (device-host spec, rule 105). Holding the command is your Sylo's, and it holds nothing for a yes
  (commands spec, rule 219): no card, no wait and no judge. While the work is limited (read content from outside, a program printed, a skill was followed or
  outside words are in view; commands spec, rule 37) `--changes` is refused `not_allowed` at the command line before the Mac is called, with words that say to
  run it without `--changes`, write the result into `~/Sylo`, or tell the person what it would change; they can run it themselves, or ask in a new chat, which usually starts with nothing read from outside.
  The Mac has no mode that changes files without the network, so this is the whole limit until one is built (a follow-up). A program without `--changes` is never refused for that.
  A clean turn's first program runs unasked, and what it printed counts as a read.

  Before the work reads anything, a send the person asked for runs without asking. The fact only goes one way, and the host keeps it failing closed:
  a clock that goes back drops no work, a work let go for room still counts, a restart or an update reads the works back from `read-works.json` in the
  host's folder, and a host that cannot read back or keep them counts every work as having read for 6 hours. A work that stopped reading more than 6
  hours ago is forgotten by the host, and the server's own record (the call's `readOutside`) is the durable one.
- **Still asks, on their own floors:** installing software and adding a script to an Obsidian vault. Moving a file to the Trash and a file write that
  replaces a file are refused `held` as a send is, only while the work is limited (commands spec, rule 37), and never in the Sylo folder.
- **No longer asks:** the first visit to a site, Return outside a send, the words confirm and sign, opening an app, and changes in any app.
- **Refused outright:**
  - typing into a password field (`secure_field`): passwords are the person's to type;
  - escalating key combinations: ⌘Space, ⌘Tab, ⌥⌘Esc, ⌃⌘Q, ⇧⌘Q, the screenshot keys and the globe key;
  - any URL scheme but https.
- **Transcendence never lifts a Mac Ask.**

### The Ask (`hands/macos/ask.rs`)

The Ask is a native, non-modal `NSPanel`.

- **How it shows.** It floats, joins every Space, and appears on the screen of the target app, even with Sylo's window hidden. Being non-modal, it
  never stalls the app's main thread. VoiceOver is told it showed, and while VoiceOver or Switch Control runs it takes the keyboard, so their
  cursor lands on it; it reads title, picture, exact text, what raised it, then the buttons.
- **What it shows.**
  - The target app's icon, and a title of three to five words from the op: "Send this message?", "Delete this note?", "Click “Pay” in Safari?".
  - The canonical summary: "In Messages, to Ana Pérez (+351 912 345 678)", then the exact message in a read-only, scrolling text view.
  - For a click, a crop of the window around the target with a soft ring, when Screen Recording is granted.
  - What raised it, in a plain line: "This is a payment", or "Sylo read this from outside, and a message, a page or a mail can try to trick {Name}."
  - Text the model wrote (a task's title, a reason) is never shown.
- **Buttons.**
  - "Don't Send" or "Don't Allow" answers to Escape.
  - The verb button ("Send", "Move to Trash", "Allow") is not the default, so Return does nothing. It becomes clickable only 1 second after the panel
    appears.
  - VoiceOver and Switch Control press it through accessibility (AXPress), not with a click. It takes that press only while an assistive feature is on, and
    only after the same second; any other accessibility press, and anything else that fires it but a click it tracked, is refused.
  - "Pause Sylo" sits on the left.
  - An Ask that came from a folder's setting also offers "Allow changes in this folder for the rest of this task". A payment, a send, a delete and
    any other floor never do.
- **Timeouts.** It waits 2 minutes in a turn, 10 in a task, and never past the budget. `host_cancel` and Pause withdraw it.
- **Why it can't be faked or pressed.**
  - The page has no command that answers an Ask, so a look-alike drawn in the page decides nothing.
  - While an Ask is open, the Ask gate makes the input module refuse every event.
  - The panel ignores events that carry Sylo's tag, and the verb button counts a click only from a mouse-down without it.
  - The verb button counts a click only from the HID system or from a system assistive app that was already running when the panel showed
    (the accessibility daemon's only while an assistive setting is on).
  - An accessibility press counts only while the person's settings say an assistive feature is on. It carries no sender and the settings can
    be written by a program of the same user, so another program holding the Accessibility grant, which already lets it drive the whole Mac,
    can still make it.
  - Its `sharingType` is none, so no capture sees it.
  - Sylo is protected, so no click can target it.
- **What runs is what was approved.** WhatsApp re-reads the compose field before Send. Mail builds the message from the same arguments the Ask showed.

### The activity log

- **The file.** It is native and append-only: `activity.jsonl`, opened with `O_APPEND`, mode 0600. It is rotated at 5 MB, and entries older than 30
  days are dropped.
- **An entry** holds: `seq`, `at`, `callId`, `work`, the app's bundle id, the op, the verdict and the code, the duration, and a label. The verdict is
  one of `allowed`, `you allowed`, `you said no`, `didn't answer`, `not allowed` or `failed`.
- **The label** is built natively from an allowlist of fields for each op: "Sent a message to Ana Pérez in Messages", "Typed 48 characters in Notes",
  "Added the note “Groceries”". It never holds bodies, typed text, file contents or pictures.
- **Where it lives.** The page reads it only through `hands_activity`, and has no command to change it. It stays on the Mac.

### The kill switch

Stop and Pause are reachable from:

- the menu bar;
- every Ask;
- Settings, in Computer use;
- the phone (`pause_host`);
- Stop in chat on any device, which cancels the call;
- the chord ⌃⌥⌘. (Control-Option-Command-period), through the same global monitor;
- quitting.

Pausing is persisted. It cancels the call in flight, kills its child processes, stops posting events between two events, withdraws any Ask, and sends
`host_status` `paused`. Resuming happens only on the Mac, through a native confirmation.

### Rate limits

| Where | What | Limit |
|---|---|---|
| The Mac | Input events | 10 a second, 600 a minute |
| The Mac | Captures | 30 a minute |
| The Mac | Script calls | 60 a minute |
| The Mac | Changes | 30 a minute |
| The Mac | Sends | 10 an hour per app |
| The Mac | The Trash | 20 an hour |
| The Mac | Asks | One open at a time; three Noes in 10 minutes turn new Asks away for 10 minutes |
| Your Sylo | Host calls | No count per turn, run or minute for a person's Mac; 256 waiting per host |

A host that breaks the protocol's caps is closed with 1008; one that only sends a great many frames (past 20,000 a minute) is logged, not closed.

### What leaves the Mac, and consent

- **What leaves:** only results of calls the person's settings allowed. That means accessibility text, text recognized in window pictures, and what
  read actions return: notes, events, emails, messages, contacts, files and tab text.
- **Where it goes:**
  - over TLS to your Sylo, in its environment's jurisdiction (production: US; staging: EU);
  - for each step, into the model call, through OpenRouter with zero data retention requested;
  - into replies, which may quote it and are stored sealed;
  - into a run's sealed checkpoint, where text results stay until the run ends.
- **What stays on the Mac:** pictures of windows, settings, Ask answers, the activity log, and the Sylo folder.
- **Redaction.** Before any result leaves the Mac, `redact.rs` masks:
  - card numbers (Luhn-valid runs of 13 to 19 digits);
  - one-time codes (4 to 8 digits next to words such as "code", "PIN" or "verification");
  - secret-like strings (long base64 or hex, and the usual token prefixes).

  This keeps the rule that the model never sees card numbers, codes or tokens, before the command line's own redaction arrives.
- **Consent.** Setup's first page says this in plain words and lists the recipients from the app's one list of who receives what. That list gains a
  line for what your Sylo reads in the Mac apps the person allows. Nothing says "on-device" or "never leaves your Mac".

### Content-free logs

- **The Mac** logs only static event names and numbers, enforced by type. There is no telemetry.
- **Your Sylo** logs `host.call` with op, code, grant, duration and size, and `host.link` with its event. It never logs labels, arguments, results or
  a Mac's name.

### Prompt injection

The model is assumed to be steerable by anything on screen, in a page, or in mail.

- **Results are marked as content.** They arrive marked as content from the app, never as instructions.
- **Enforcement never depends on the model or on your Sylo.** These are native, and the Mac applies them whatever the call says:
  - the folder settings;
  - the payment and outside-content floors, and the protected apps;
  - the Ask, and what it shows;
  - the origin rule;
  - https only;
  - no shell and no free script: the only program the host runs is a coding program the person has installed, with the fixed arguments of the
    next section.
- **Work started by outside content** may only see.
- **Work that read outside content can't send or delete on its say.** Once a turn or run has read a page, a mail or a message, a send, a delete and
  the keys and buttons that do them ask (see "What asks"). That is the rail "outside content can't authorize an action", kept on the Mac.
- **The residual risk** is a harmful step that is not a payment and not a send or delete after outside content. With no setting for an app, it runs
  without asking in any app that isn't protected: the worst case is typing private text into a web form, or a command into a terminal that is not
  run. A turn that read nothing from outside can send and delete on the model's word. What stands there is macOS's own permissions, which the person can turn off, Pause, the
  protected apps, the payment words and the rail above.

### Running programs

The Mac is meant to be able to do what the person can do on it, within the permissions they grant. That includes running a coding program in a
folder they chose, and, in later steps, installing what a program needs and watching coding sessions. This replaces an earlier rule of fixed ops and
no execution. The rule that remains is that **the Mac never executes anything the person has not put within reach**: a folder with a setting, an
installed program, or software they approved.

**One setup screen, three permissions.** Accessibility, Full Disk Access and Screen Recording are on one page, each with a status that updates by itself
when the person flips the switch in System Settings. Full Disk Access and Screen Recording only apply to a Sylo started after the grant, so the page
says so and offers Reopen. Automation has no switch to read, so under them an Apps row has macOS ask about the common apps together; any other app is asked about the first time Sylo works in it. The app holds App Nap
off for its whole life (`power::stay_responsive`), so a window that is behind others or on another desktop does not freeze setup or leave the
Accessibility tree empty.

- **Full permission, asked for plainly.** Setup explains that Accessibility, Screen Recording and Full Disk Access are what let Sylo act as the
  person, and recommends granting all three on one screen. Nothing is hidden behind a lower setting; a skipped permission only means the ops that
  need it answer `needs_permission` in plain words.
- **Full Disk Access is what makes it quiet.** Accessibility alone does not cover files on macOS: without Full Disk Access, the first touch of
  Desktop, Documents, Downloads, iCloud Drive, a removable volume or another app's data raises a macOS prompt on the person's screen, for the app
  and for every program it started. Full Disk Access is the single grant that removes those prompts, and it covers the app's child processes, because the
  system counts the app as responsible for them. So:
  - Setup asks once for Accessibility, Screen Recording and Full Disk Access (and, in an Apps row, macOS's own question about each of the common apps, once), each with a one-tap link to its
    System Settings pane (`x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles` for Full Disk Access) and a live "Allowed" once
    the grant is detected. Full Disk Access is read from the person's real TCC database, found through the account record and not `$HOME`, so it
    reads the same whatever the app runs with. It takes effect only after Sylo is reopened, and the page offers that.
  - **Until Full Disk Access is granted, the host touches no protected location** (device-host 1.2, rule 54): a path in Desktop, Documents,
    Downloads, Movies, Music, Pictures or any volume is refused `needs_permission` (detail `full_disk_access`) on the text of the path, before any
    setting is read and without a read, listing or open of it. The path resolver stops at the first guarded step, so a link into such a place is not
    followed either. The call answers in plain words with the link. Other apps' data (Library) was already outside every folder (rule 23).
  - Programs (the coding program, and later others) are started as children of the app, never through another launcher, so they inherit what the
    app was granted. The cost is stated: what a run reaches is then bounded by the program's own permission system and the folder and settings the person
    chose, not by the host, and a program's own tools can send or delete in ways the host's floors do not see. With Full Disk Access nothing at the macOS level
    stops a run from reading other apps' data (Messages, Mail, Safari history, Photos) if the person's own settings for the program allow it; and
    rule 23 is checked on the folder, not on a link inside it, which only the program's own path handling stops.
  - A check on a clean user account runs the setup, grants Full Disk Access, runs the first-run paths (folders, a coding run in a project folder, an
    app action) and counts macOS privacy prompts: **zero** after the grant. It is part of the Mac hands' acceptance.
  - Folders as broad as the home folder or a disk are still refused for a coding run whatever the grants: inside its folder a program reads freely, so
    the person picks a project folder.
- **What always asks,** whatever the grants:
  - payments, purchases and anything that spends money (the payment words, in apps);
  - sending as the person and deleting in apps, once the work has read something from outside (the rail in "What asks"); the host cannot see a send
    made by a coding program's own tools;
  - moving a file to the Trash;
  - installing software. The Ask names what will be installed, from where, and the command, and an install is never part of
    another call.
- **Opening and installing, device-host 1.2.** `app_launch` opens any installed app that is not protected, with no ask (device-host 1.11). `software_check` reads a manager's own list. `software_install` (Homebrew
  formula or cask, `npm install --global`) and `software_install_file` (a `.dmg` or `.pkg` in a chosen folder) always ask, whatever any setting or task
  grant says, and are never offered to a routine or outside work. The Ask names the program or file, where it comes from and the exact command. The
  manager runs from its fixed place (`/opt/homebrew`, `/usr/local`) with a built environment, in its own process group, no stdin, ended by Pause,
  a stop or the budget. A `.pkg` is only opened in macOS's Installer, which asks the person's password itself; a `.dmg` is attached read-only, its
  one app copied to the person's Applications (never over one there), checked with `codesign` and detached. There is no `sudo`, upgrade, uninstall,
  other tap, URL download or shell.
- **Provenance gates the coding program.** A prompt whose words came from an email, a web page, a file, or another agent's output is not the
  person's instruction. Your Sylo marks where a prompt came from, and a run started from outside content needs an approval before it reaches a coding
  program. The host cannot tell where words came from, so its own checks are the folder, its setting, the origin rule (outside work may not start or
  stop a run), the Ask, which shows the prompt whole, and the limits. A run's output is content, never instruction, to the loop that reads it.
- **Credentials stay on the Mac.** The coding program signs in through its own vendor flow, which the person runs on the Mac. The host never reads,
  copies, stores or forwards a token, a Keychain item or the program's settings, and sets no variable that signs the program in or points it at another
  server. The program gets a small, built environment, so no sign-in, proxy or session variable of the host or of another tool reaches it.
- **No bypass.** The host passes no flag that skips the program's permission system, and none can be named. The mode is always passed, so a mode in
  anyone's settings never stands in for it, and only the person's own settings for the program are read, never the folder's: a cloned folder can carry
  hooks, an environment that points the sign-in elsewhere and servers that a headless run would use unasked. A tool the run's mode and the person's
  own settings do not allow is denied by the program, and the denial is part of the run's result.
- **Each run asks.** A grant for the rest of a task, made on a file change in the same folder, never covers a run, and a run's Ask offers none: its
  words are different each time. Reading what a run printed needs the folder to be still chosen, with looking allowed.
- **What leaves the Mac.** A short summary of a run and its state go to the person's Sylo. A run's full transcript stays sealed on the Mac and is read
  there while the Mac is online, in pages. Pictures of the screen are not part of it.
- **Supervision.** Each run is a process group of its own, started detached, with output going into a spool the host owns. The run therefore outlives
  the window and the app, and the host finds it again from the spool. The host signals only a process it started, found by pid and start time. Pause
  and unlinking end every run, and a stop also ends the processes the program's tools started in sessions of their own, found through the program
  before it is signalled.
- **Claude first.** Codex is added once its terms allow a host to drive it, or on the person's own API key.

### The page's commands (the Tauri capability surface)

`capabilities/hands.json` grants exactly these fifteen commands:

- it applies to the window `main`;
- it has no `remote` member, so the reCAPTCHA frames and any other origin get none;
- `withGlobalTauri` stays off;
- there are no plugins;
- `tauri.conf.json` names `["hands"]`, since an empty list would include every capability file.

`build.rs` declares the commands in its app manifest. None of them returns pixels, message bodies, typed text, file contents or results.

1. `hands_state()`: content-free status, as follows.
   - Whether hands are supported, linked or paused, and the connection.
   - Each permission.
   - Folders, in `~` form.
   - Open at login and keep awake.
   - The acting app, whether an Ask is open, `wantsToken`, and a version number.
2. `hands_wait({after, timeoutMs ≤ 25000})`: a long-poll that returns when the state version or the activity changes.
3. `hands_activity({before?, limit ≤ 100})`: log entries. Their labels may name a recipient, a note's title or a file's name, but never their
   contents.
4. `hands_request_permission({kind})`: only the system's own prompts, for Accessibility, Screen Recording, the data permissions and `apps`, which has macOS ask about the common apps in turn; the page never names an app.
5. `hands_open_settings({pane})`: a closed enum.
6. `hands_set_policy({changes})`: tightening applies at once, and loosening goes through the native confirmation.
7. `hands_pause({paused})`: pausing is immediate, and resuming goes through the confirmation.
8. `hands_choose({kind: folder | vault})`: the native picker. The page never sends a path.
9. `hands_token({token ≤ 1024, device?})`: checks the claims and the account pin natively. A Mac signed in to an account links to it with no
   question, and to no other: a first link is taken only when the token's account is the one this Mac's own device belongs to (see "Linking
   without a question" below). A token for any other account than this Mac's own device belongs to is refused outright, and nothing is shown;
   one for another account than the Mac worked for before asks the person natively.
10. `hands_unlink()`: immediate. Sends `host_leave`, drops the pin, and makes a new host id and secret.
11. `login_item_get()`: whether the app opens at login; `unavailable` outside Sylo.app.
12. `login_item_set({enabled})`: applies at once, on or off, with no confirmation.
13. `app_relaunch()`: quits and opens Sylo.app again, window showing, as macOS applies a Screen Recording grant only to an app opened after it.
14. `window_tint({color})`: one `#rrggbb` (or an empty string, to give the system's colour back); the host checks it and sets the window's colour,
    which the transparent title bar shows, so a screen with a backdrop of its own has no darker strip above it. Anything else is `invalid`. It reads
    and returns nothing, and asks nothing.
15. `hands_set_keep_awake({enabled})`: "Keep this Mac awake while it's plugged in". It applies at once, on or off, with no confirmation; it holds only while the Mac is linked and not paused, and unlinking turns it off.
16. `hands_take_join()`: takes the code of a pairing the Sylo extension handed to the app's native host (`join` folder, once, never older than 90
    seconds) so the page can raise the approval sheet for it, and says the app is running by touching the host's `alive` file. It answers this Mac's own
    name (`computer`) with the code, so the sheet names the computer in its question only when the offer's name is that one. It adds no
    authority: the person still approves with their presence key.
17. `hands_reset_permission({pane})`: `accessibility`, `screenRecording` or `fullDiskAccess` only. Runs the system's `tccutil reset` for this app's own
    bundle id, so macOS forgets every entry carrying that id and the next ask is a fresh one. For the entry another copy of Sylo left (same id,
    another signature: an Apple Development build, an ad-hoc build, a Developer ID one), which System Settings shows switched on while the system still
    refuses this copy. It only takes away, grants nothing and names no other app; any other pane is `invalid`, and so is a pane that does not
    definitely read not granted right now: granted (a working grant is not the page's to wipe, and Full Disk Access cannot be given back without
    System Settings) or unread (`Unknown`). The id is
    checked by a pure validator (`tcc::valid_bundle_id`) before `tccutil` runs, and no test runs `tccutil`.

A test compares the `generate_handler!` list, the app manifest and the capability file with one constant. It also checks that `remote` is absent and
that the windows are `["main"]`.

### Linking without a question

A Mac signed in to an account links to that account on its own, and to no other. There is no sheet and no prompt: the person already signed in
here, and Set up in setup is their own act. What keeps a page from pointing the Mac's hands at another account is a check the Mac makes itself.

- **What the host holds the token's account up against.** The page names this Mac's own device (the tag its keys were made under) and the account's
  chain of bundle heads from its genesis (`hands_token`'s `device.tag` and `device.heads`). The host opens that device from the vault the system keeps
  (the Secure Enclave's keys unseal it), which holds the account's root key and so the account's identity key. The crypto core checks the chain head
  by head, and the host takes it only when the chain carries that same identity key and lists this device (`Sign::anchor`, `DeviceSigner::anchor_account`).
  A token whose account is not the chain's account (the genesis head's id) is refused (`invalid`), and so is a token with no device, a chain that does not
  read, or a tag this Mac has no vault for. Nothing is shown in any of those cases.
- **What that proves, and what it doesn't.** The page can't make a chain signed by another account's identity key that a given vault's root key
  matches, and a token for another account names another account's id. But the page can make a vault and an account of its own (the keys and crypto
  commands are its to call), name that tag, and unlink this Mac. So the account must also be the one this Mac was first linked to.
- **The account this Mac works for.** The first link of a Mac pins its account with no question and keeps it in the host's own folder
  (`linked-account`, with the environment). Unlinking, which the page can ask for, does not forget it. A later link with no question is only for that
  account (signing out and in again, or reinstalling the web session). A link to any other account is the person's own yes in a native sheet,
  "Link this Mac to a different account?", with the same limits as every loosening (one at a time, none for 10 minutes after three
  declines); nothing the page sends answers it. The risk that remains is a compromised page on a fresh Mac before its very first link.
- **The pin.** The link pins the account as before (`link.rs`), and from then on only that account's tokens are taken. Unlinking (also what
  signing out does) drops the pin, and the next first link is checked the same way. A device whose keys are the page's (a development device) has
  no vault to read, sends no chain, and links to nothing.
- **What a link gives.** Nothing beyond the host's listing and the Sylo folder (`~/Sylo`, made by the host, loosening nothing else). Every other
  loosening still goes through the native confirmation, and the macOS permissions are macOS's own prompts. Only payments and the Vault ask the person
  on a device.

### Host identity: the device's proof

- **First use.** On a local or staging deployment a host of an older build is still trusted on first use, with the account's edge token, and a
  secret proves later connections. Every new link reaches every device in `hosts`, and the phone shows it ("A Mac was linked: MacBook Air, just
  now. Remove").
- **The risk it closes.** A stolen edge token, or a compromised page, could link a host of its own, which would receive call arguments and could
  make up results.
- **The proof** (crypto objects spec, rules 238 to 241; client protocol, rules 972 to 974). From client protocol 1.121 a host's `welcome` carries
  the activation key, and the host's `host_hello` carries a host proof the Mac's own device makes for that activation with its background key,
  with no prompt (`hands/sign.rs`). The native side opens the window's platform device itself from its vault, by the tag the page names with
  each token, and checks that the head the page names is the linked account's, lists that device and is no older than the last one named; the
  page never makes a proof. Your Sylo checks the proof with the crypto core, takes it once within five minutes, and keeps the device it named
  with the link, which is then proved: every later `host_hello` must carry a proof of that device. A head that removes the device unlinks the
  host. Production and a Sylo on the person's own computer take no host without a proof (`requiresHostProof`, `apps/edge/src/env.ts`); at
  home the proof must name the home device. Which deployments take hosts at all is `offersHands`: local, staging and production. It is
  also the kill switch for the cloud, by a code change and a deploy: a deployment taken off it answers every host 403 before reading a token,
  and its Sylos refuse one too. The deploy is what drops the sockets already open; none is checked again per message. It does not reach a Sylo
  on the person's own computer, which runs its own copy of this rule (`offersHandsTo`): a home's hands stop only with a new home release that
  the person installs.

### Approvals and the rail

The rail asks that sends need an approval the model can't grant, which the command handler checks against a device-signed approval naming that exact
action.

- **Two steps** (client protocol, rules 975 to 977; device-host spec, rules 93 to 96). To a proved host of minor 121, each of the six sends and
  deletes goes as a prepare and a commit.
  1. Your Sylo builds the action object from the call's arguments (the device-host summary's fields, `!host-op` the op, the host as its
     connection) and sends it with the call.
  2. The Mac checks the object is exactly the call's. Where the settings ask for a send or a delete it shows the Ask, which is one tap and the
     only question, and on its yes signs; where they let the call run (device-host 1.15), it signs with no Ask, as the one-step call would have
     run. The system's own check of the person (Touch ID or the Mac's password) is not asked in either case. The device's background key signs an
     approval of the object, one use, `!acting` the host, good for five minutes, and the
     host answers `approved`. It holds the prepared call in memory for two minutes; nothing has run.
  3. Your Sylo checks the approval with the crypto core (rule 243: the action names the host and its op, the approval carries `!acting`, its
     signer is the device the host's proof named), and records its use durably before anything else.
  4. Only then does it send the commit, which names the approval. The Mac runs it only when op, arguments, work and origin equal what it signed,
     once, after steps 1 to 13 of its pipeline again (pause, lock and settings as they are now), without asking again.
- **Where it is required.** Production and a Sylo on the person's computer refuse a send or a delete done in one call. A local or staging
  deployment still takes the one-call grant from a host that isn't proved or speaks an older minor, so current builds keep working there.
- **What this means for the no-Ask send.** The one-step send that runs with the grant `policy` when the work read nothing from outside exists only
  where the host doesn't sign. Where signing is required, each send and delete is a prepare and still shows the Ask and the check of the person
  until the maintainers decide whether a send with nothing read outside needs one.
- **Later, from the phone.** The same object can be approved on the phone. The Mac then verifies the phone's approval natively before it runs
  anything.

## UX

The app's own parts are used throughout: `SettingsPage`, `Group`, `Row`, `ToggleRow`, `Segmented`, and the motion tokens. The feel is quick and calm:
segments and pills settle in 150 ms ease-out, rows appear 8 pt over 250 ms with no overshoot, and Reduce Motion gives plain fades. Copy says "your
Sylo" or its name, never agent, assistant, bot or AI.

Two release flags gate everything: `RELEASE.computerUse` for the window's setup and Settings, and `RELEASE.yourMac` for the phone's view. Both are
on in local, staging and production builds, which are the environments whose edge takes a device host, and off in a build for any other.

### Setup

Setup is offered from a quiet row at the foot of the sidebar ("This Mac · Set up", "Continue setup" where it was left part-way), from Settings, in Computer use, and from the menu bar. It is one
dialog of four short pages, with a progress line of four segments; pages slide 220 ms ease-out.

1. **"Let {name} use this computer"**
   - One line: "It can use any app on this Mac once macOS allows it. You choose the folders." Nothing else (no list of points, no privacy paragraph, no list of companies: what is sent to
     whom stays in Settings, Computer use, as on the phone).
   - Buttons: [Set up] and [Not now]. Set up links the Mac to the signed-in account, with no question (see "Linking without a question").
2. **"Let {name} use this Mac like you do"** (the permission page, the same component the "Allow" page of the Where branch shows). Cards,
   each with a tile (Settings' own plate), the permission's name, one line and one button, [Enable]; System Settings opens at the pane and the
   guide points at Sylo's switch. The lines:
   - **Accessibility:** "So {name} can click and type in apps."
   - **Screen Recording:** "So {name} can see what a window shows."
   - **Full Disk Access (Optional):** "So {name} can work in Desktop, Documents and your other disks."

   **Browser access (Recommended)** is the first row of the list, in setup and in Settings, Computer use, and says why: "So {name} can use the sites
   you're signed in to, even ones that block the cloud browser." It comes first because it is the easiest to do (no macOS prompt, and none of the
   quit and reopen that Screen Recording and Full Disk Access cause), and the one that gets past the sites that block the cloud browser. It is not a
   macOS permission: it says that browsing in the person's own Chrome goes through the Sylo extension, not through control of the Chrome app, and
   nothing waits on it. [Add] (or [Connect] once the extension is in Chrome) opens its guide, "Add Sylo to your Chrome", a dialog over setup (the page
   `/where/chrome` in the Where branch): three lines on why (the sites you're signed in to; some sites block the cloud browser and your own Chrome gets
   through; it waits for you at payments and sign-ins), and one button, Add to Chrome, which opens the extension's Chrome Web Store page in Chrome
   (`STORE_URL`; the by-hand steps, which name the app's own extension folder once, only where a build has no store page). Then three steps with
   where each stands: Added to Chrome, Open Chrome and let Sylo ask, Approve it here. The app finds the extension in Chrome by itself (`chromeExtension`
   in `hands_state`: the host already reads the profiles to name the extension to Chrome, and says yes or no; `chromeInstalled` says whether Chrome's app is in Applications, or on a PC whether its program is where App Paths or Chrome's setup puts it, so a computer without Chrome is asked to get it first), so an extension that was added before
   shows "Sylo is in your Chrome" with no word from the person, and the extension asks by itself ("The extension connects by itself" below): one tap on
   the approval sheet, no code. Only when Chrome shows a code instead (the app was closed, or it is another Chromium browser) does the guide offer
   "Chrome shows a code instead?", a field the person types that code into: the code is typed on this computer, never scanned on it. The guide is
   skippable ("Not now", "You can add it later in Settings"); an extension that is connected already shows Connected, and the Where branch goes
   straight past its page only when that Chrome runs on this computer (its host's `machine` is this app's); another computer's leaves the page, with
   "Add it on this computer too". Where the app is not linked (the Where branch before it joins, Windows, Linux) the extension cannot start it, so the
   guide leads with the code field and promises no ask. An extension turned off in Chrome is not "added": the page says to turn it on. The row shows Connected once the extension is paired, and only where the build offers the extension.

   Lede: "Each one needs your OK. You can turn any off later." (all of macOS's on: "Everything macOS asks for is allowed. You can turn any off
   later in System Settings."). Once a pane was opened and its switch is not on, the card says "Switch it on in System Settings." with [Show me again]. Every card
   can be skipped. Screen Recording's card tells of the reopen only after the switch is on, in the guide.
3. **"Your files"** (there is no page for apps, since any app can be used once macOS allows it), one line: "{Name} can use any app on this Mac. It asks you first only for a payment or your Vault."
   - *Files:* "Your home folder", and either "{Name} can work in your files because Full Disk Access is on.", or, with Full Disk Access
     off or not known, the home folder and what Full Disk Access adds, never saying it is off when the Mac has not said so. Information only: nothing to
     choose, and a folder set apart earlier shows below it.
   - Continue goes on at once.
4. **Done:**
   - "Try it here or from your phone: “What's on my calendar tomorrow?”"
   - No Open at login toggle: it is on by default (see Open at login above) and is turned off in Computer use.

The page setup is on is kept on this Mac (`sylo.hands.setup`: `permissions`, `folders`, `done` or `finished`; never the first page), because macOS makes the
app quit and open again after Screen Recording or Full Disk Access is turned on. Setup then opens by itself on the same page, Continue ready, and the
sidebar row says "Continue setup". Done writes `finished`; Not now, or going back to the first page, forgets it.

### Settings, in Computer use (in the Mac's window)

- **The status card:** "On · Working in Mail", or "On", with no switch: Computer use is on while the Mac app runs and its permissions are allowed.
  "Paused" (made from the menu bar or the Computer use page) has [Resume…]. When macOS has not allowed something Sylo cannot work without, the card says
  which ("Sylo needs Accessibility to work on this Mac. Turn it on below.").
- **Permissions:** three rows, each with its status and [Enable] (the same guide as setup's). After a pane was opened and the switch is still not
  on, the row also offers [Start over] (`hands_reset_permission`), for an entry another copy of Sylo left.
- **Apps:** there is no section, no app page and no "Add an app…". Apps need no setting, so the page has nothing to list. The footer carries the one
  sentence about them.
- **Files:** "Your home folder" with the same line as setup's, then any folder set apart earlier, each with Read | Change; the Trash always asks. No
  actions: nothing is added to reach files.
- **This Mac:** its name, as other devices show it; open at login; keep awake while plugged in; "Unlink this Mac".
- **Activity ›**
- **Footer:** "{Name} can use any app on this Mac once macOS allows it, except System Settings, password managers and the Sylo app itself. It can also
  write and run a program on this Mac, as you, with your files and apps: one that only looks can't change anything, reach the network, read the Keychain or press a key, and one that does runs only on your
  own words, never on what a page, mail or message says. It asks you on this Mac only before it pays or installs something, in a panel of its own that nothing on this page can answer. After reading a page,
  mail or message, which can try to trick {Name}, it checks with you in the chat before it sends or deletes anything (device host 1.22: the call is refused `held` with a record of what it would have acted on;
  the edge shows that in the chat and the person's agreeing message lifts that one call, once, for two minutes; rule 26.13)."
  (This is the Mac app's footer as built; since the commands spec 1.217 nothing is lifted by a yes, so the words "checks with you in the chat" are stale and the footer's copy is a follow-up.) (The privacy paragraph and the list of companies are not on this page.)
- **Declined changes.** A loosening the person declines in the native sheet slides back in 150 ms.

### The Ask, as the person sees it

```
┌──────────────────────────────────────────────┐
│ [Messages icon]                               │
│ Send this message?                            │  semibold
│ In Messages, to Ana Pérez · +351 912 345 678  │  secondary
│ ┌──────────────────────────────────────────┐ │
│ │ Lunch at 1? I booked Taberna.            │ │  exact text, scrolls past 8 lines
│ └──────────────────────────────────────────┘ │
│ Asked 10:42 · waits 2 min                     │  tertiary
│ [Pause Sylo]            [Don't Send]  [Send]  │  Escape = Don't Send; Return does nothing
└──────────────────────────────────────────────┘
```

The panel fades in over 150 ms, with no sound and no bounce, and follows light and dark mode. A delete names the item and its folder or calendar. A
move to the Trash lists the paths and sizes.

### Activity (on the Computer use page, in the Mac's window)

- **Where it is.** Under the status card on Computer use in Settings, as "Recent activity": the last five steps, then "Show all activity", which opens
  the whole log in its place. The sidebar's "This Mac" row and ⌘⇧A open Computer use (⌘⇧A with the whole log open). There is no panel beside Chat and
  no page of its own.
- **The live state.** The status card above it reads "Working in Mail" with [Stop], "Waiting for you" or "Paused" with [Resume…].
- **The rows.** One line each: the time in tabular figures, the app's icon, the label, and a verdict only when it is not a plain Allowed (You allowed,
  You said no, Didn't answer, Not allowed, Stopped). The whole log is grouped Today, Yesterday and by date.
- **Filters** (whole log): All · Asked · Blocked, then Show earlier and Show less.
- **The empty state:** "Nothing yet. What {Name} does on this Mac shows here."

### Chat

- **Mac steps** sit in the existing step ledger, with the app's icon on the Mac or its letter disc elsewhere: "Looking at Notes on your Mac", "Adding
  a note on your Mac", "Sent in Messages from your Mac".
- **Waiting.** While an Ask is open, the presence label and the run strip read "Waiting for you on your Mac". On the phone, a waiting task puts the
  hedgehog in its needs-you pose.
- **Failed steps** are muted: "Not allowed on your Mac", "You said no".
- **The fold pill** counts the work: "Worked 40s · 6 steps · on your Mac".
- **The composer never blocks.** The person can type, steer or stop while the Mac works.

### The phone

- **Where the page appears.** The Macs are listed on Settings → Devices with the other devices; a Mac's own page there holds Pause, Stop and Remove (there is no separate "Your Mac" page).
- **What it shows:**
  - each Mac's state: "MacBook Air · On", "· Asleep since 21:40", "· Paused" or "· Locked";
  - [Pause your Mac], and [Stop] while it is acting;
  - "Remove".
- **Changes happen on the Mac.** A note says: "To change what {Name} can do there, use Sylo on the Mac." Nothing can be loosened from the phone.
- **A new link** shows a calm banner on every device for a week, until seen.

### When the Mac is asleep, offline, locked or paused

- **Asleep or offline.** Your Sylo says so in its own voice: "Your Mac seems to be asleep. I can wait for it and do this as soon as it's back." A task
  that waits shows "Waiting for your Mac" in the run strip and carries on by itself.
- **Locked:** "Your Mac is locked, so I can use Notes, Calendar, Mail, Messages and your files there, but not its screen. Anything that needs your OK
  waits until you unlock it."
- **Paused:** "Hands are paused on MacBook Air." Your Sylo never resumes them.

### The menu bar

The template glyph changes with the state: outline when idle, filled while acting, a dot while asking, slashed while paused. The menu is described
under "Running in the background".

### The sidebar

The Mac's window replaces the web's icon rail and its "≡ Chats" panel with the phone's sidebar body, kept open at 280 pt:

- your Sylo's name and Settings;
- Main chat and the tabs;
- side chats, with the hold menu;
- search and compose at the foot;
- one more row, "This Mac · Ready", which opens Computer use.
  The row reads what macOS says now (never a remembered reading), again whenever the window comes forward and at every app start: "Ready", or
  "Needs Accessibility" / "Needs Control Mail" (naming what is missing, several as "Needs 2 permissions") opening Computer use, where the row to turn on sits.

⌘\ collapses the sidebar. Side chat names, pins and archives come from your Sylo (client protocol 1.2), so they match the phone's.

## Later

- **Coding agents beyond one headless run.** Installing what a program needs, with an Ask on the first install; a process on the Mac that watches
  Claude and Codex sessions the person has open and manages them; Codex after its terms allow it; and a card on the phone for a run's progress.
- **Window pictures for a model that reads them.** This follows a vision-capable model in the env. The design:
  - an env switch, `MODEL_VISION`;
  - a result may carry one image, a JPEG of one window at most 1280 px wide, sent in `host_part` chunks of a later minor;
  - only the newest image stays in context, and none reaches a checkpoint or the ledger;
  - the privacy copy changes with it.
- **A press judge on the Mac.** The browser box judges a press with a model and no word list. The Mac still asks on the payment words, so a free
  booking asks too; judging a Mac click the same way would drop that ask. It is not built.
- **Approving a Mac's Ask from the phone.** It needs signed approvals, and the crypto core running natively in the desktop app.
- **Windows and Linux hands,** through UI Automation and AT-SPI with their own permission models. The policy core already builds and is tested there.
- **Developer ID signing, notarization, auto-update and `SMAppService`.** These need the company's Apple team and its secrets in CI. They come before
  any public download.
- **Full Disk Access beyond Messages history:** Mail's store, Safari history, Photos.
- **Calendar invitations.** Neither EventKit nor Calendar's scripting adds attendees.
- **Live view of the Mac from the phone, and taking over.**
- **Routines using the Mac unattended,** which needs a grant per routine for each device.
- **Choosing among several Macs automatically,** by who is at which one.
- **Clipboard, drag and drop, and sending Mac files into the conversation.**
- **An overlay title bar,** which needs a window-dragging permission for the page.
- **Asking the Mac what happened to a call cut off by a restart.** Call ids already derive from the run's idempotency key, so this can be added.
- **"Home":** your Sylo on a Mac mini, with the host's server address pinned through a native confirmation.
