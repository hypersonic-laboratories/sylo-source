# sylo-chat

The terminal client: text your Sylo from a terminal, speaking the client protocol
([`docs/specs/client-protocol/v1.md`](../../docs/specs/client-protocol/v1.md)) like the app does. It runs from source with the repository's
Node; where a backend signs people in, it also loads the crypto core's WebAssembly module, so build that first (`pnpm gates:rust`, then
`pnpm build:wasm`: the root [`README.md`](../../README.md#set-up)). Without it, signing in stops and says so.

## Usage

From the repository's root (`pnpm chat --help` prints this):

```
pnpm chat [--env local|staging|dev] [--url <ws url>] [--api <url>] [--user <id>] [--after <seq>]
pnpm chat ... --send <text> [--send <text> ...] [--thread <id>] [--wait-reply] [--timeout <seconds>]
pnpm chat ... [--send <text>] --attach <file> [--attach <file> ...] [--thread <id>] [--wait-reply] [--timeout <seconds>]
pnpm chat ... --voice <audio file> [--voice-ms <ms>] [--thread <id>] [--wait-reply] [--timeout <seconds>]
pnpm chat ... --approve|--decline [--card <card id>] [--wait-reply] [--timeout <seconds>]
pnpm chat ... --sign-routine [--cancel-routine] [--card <card id>] [--wait-reply] [--timeout <seconds>]
pnpm chat ... --pick <n> [--pick <n> ...] [--card <card id>] [--wait-reply] [--timeout <seconds>]
pnpm chat ... --import-history <file.json> [--wait-import] [--carry-on <n>] [--timeout <seconds>]
pnpm chat ... --replay [--timeout <seconds>]
pnpm chat ... --reset [--timeout <seconds>]
pnpm chat ... --echo-host
```

- With no mode it shows the thread live, and you can type at any time, even while your Sylo replies: `/stop [run]`, `/steer [run] <text>`,
  `/card [card] <n...>`, `/help` and `/quit`; `//text` sends text starting with `/`. `/notes [more]` lists the notes your Sylo keeps about
  you, newest first, and `/note add <text>`, `/note edit <id> <text>`, `/note topic <id> [topic]`, `/note remove <id...>` and
  `/note restore <id>` change them as a device does (the client protocol's notes, rules 137 to 153). A note is put back with the words
  this terminal saw before it was removed, so only one removed while it ran.
- `--send` sends each message in order, waits for each acknowledgement and exits; with `--wait-reply` it also waits for the reply.
  `--thread <id>` sends them (or the message of `--attach`, or the voice note of `--voice`) into a side thread of that id instead of the
  main one (a new id opens a new side thread, as the apps do), and `--wait-reply` then waits for a reply in that thread.
- `--attach` sends pictures and files (up to 6, each up to 100 MiB) in one message, with the words of one `--send` or none, as the app does
  ([client protocol](../../docs/specs/client-protocol/v1.md), rules 546 to 575): each file is brought in with `attach_put` a part at a time,
  the next part once your Sylo has taken the one before, and the message names them once every one is kept. The name is the file's, the type
  its ending's; your Sylo goes by the bytes. The app shrinks a photo to 2048 pixels on its long edge as a JPEG first; this client sends a
  picture as it is, so give it one that size or smaller.
- `--voice` sends an audio file (`.webm`, `.m4a`, `.ogg`, `.wav` or `.mp3`, up to 1.5 MiB and 5 minutes) as a voice message, which your Sylo
  writes down and takes as your words (rules 521 to 531). How long it runs is read from a `.wav`'s or an `.m4a`'s header; give it with
  `--voice-ms` for the others. No meter level goes with it, so your Sylo judges whether anything was said by the words alone.
- `--approve` answers an approval card as the person's phone does (rules 94 to 99): it writes what the card's action object says, then the
  dev user's own dev device signs an approval of that object with its presence key, in the crypto core, and it waits until the action is
  carried out. It answers the card `--card` names, or the oldest open one once the thread has synced, or the next to open before the timeout.
  Only a dev user signed in at a backend (below) has such a device; a lab device never approves, and production refuses dev devices. A Sylo
  whose storage began less than two minutes before refuses the approval as possibly used before (crypto objects spec, rule 78), as after
  `--reset`; the client signs it again every 15 seconds until the timeout. `--decline` declines the card the same way, with no key.
- `--sign-routine` signs a routine card as the person's phone does after their yes (client protocol, rule 113): the dev user's own dev device signs
  the routine intent with its presence key, puts its deposit and sends it, for the card `--card` names or the newest open one that is no seeded
  default. `--cancel-routine` goes with it: the run remembers the routine it signed and, when it ends (done, failed, timed out, or Ctrl-C or
  SIGTERM), sends the cancel statement the app sends (crypto objects spec, rule 97) to the edge's cancel route, so a bench run leaves no routine
  running. It cancels only what this run signed, prints one line for it, and exits 1 when the cancel was not recorded. Without it nothing is cancelled.
- `--pick` answers a choice card as a tap on it does (rules 35 and 36): the options at the places it names, from 1, as the person sees them
  without knowing their ids; several only on a card that takes several. It answers the card `--card` names, or the oldest open one once the
  thread has synced, or the next to open before the timeout, and waits until the card has the answer. The answer is the person's message.
- `--import-history <file.json>` brings in a whole history from another assistant as the app's Import screen does (a deep import, client
  protocol change `history_import`): the same body (`buildHistory`), cut into the same parts and sent by the session's own `importPaste`
  with `history: true`, 500 parts at once and the next 500 a minute later, on a connection whose `welcome` settled `history_import`. The
  file is JSON, `{"from"?, "conversations": [{"at"|"day"?, "messages": [{"role": "person"|"other", "text", "at"|"day"?}]}]}`
  (`src/history-file.ts`): `at` is milliseconds since the epoch, `day` a calendar day `YYYY-MM-DD` (sent as noon UTC of it); a message with
  neither takes its conversation's, else the one before it, and one with none is left out. Only the person's messages go, each with the
  opening of the other side's message before it (200 code points, context only), as the app sends them; `from` is the origin the source
  is filed under (`file` unless given). With `--wait-import` it waits until your Sylo has read the history or stopped, and `--carry-on <n>`
  carries it on up to `n` times when it stops for its allowance (`source_resume`, the app's Carry on). It prints one line of JSON at its
  end, `{"history_import": {"state": "done"|"stopped"|"refused"|"timeout"|"sent"|"not_sent", "messages", "read", "facts", "same", "cut"?, "paused"?, ...}}`:
  counts, days and fixed words, never a word of the history. It exits 0 once the history is read (or, without `--wait-import`, taken), 1
  when your Sylo refused or stopped it or the time ran out.
- `--replay` prints the thread after `--after` (by default where this computer left off; `0` for the latest 200 messages) and exits. For each task that ended, it also prints that task's steps, each with its call and masked result, as the task's detail holds them.
- `--reset` clears the dev user's Sylo there, the whole thread and its notes, and exits.
- `--echo-host` connects as a device host that runs nothing, until Ctrl-C, to try your Sylo's side of hosts without a Mac. It offers every op
  of the device-host spec ([`docs/specs/device-host/v1.md`](../../docs/specs/device-host/v1.md)); a call that only looks gets made-up text
  at once, and one that could change something waits a second, as if the person were asked, then gets made-up text and `asked`. It takes
  `host_pause` and `host_cancel` as a host does. Local and staging only: production takes a host only with a proof its device signs, and an echo host has no device. Unlinked from one of the dev user's devices,
  it's refused from then on, forgets itself, and links anew the next time. Once it has linked, the dev user's Sylo is offered `sylo mac`, so
  its actions can be tried against it.
- `--timeout` is how long to wait before giving up, 20 seconds by default.

Exit codes: 0 done (for `--approve`, the action carried out); 1 not delivered, refused or timed out; 2 bad arguments, a file that can't be
sent, or no usable token or device; 3 your Sylo speaks a newer protocol.

## One sylo command

`src/sylo-main.ts` runs one line of the `sylo` command line your Sylo itself runs (`@sylo/cli`), prints its result and exits, asking nothing:

```
tools/chat/src/sylo-main.ts --env dev --user dev-bench note list
tools/chat/src/sylo-main.ts note list --topic home --page 2
tools/chat/src/sylo-main.ts help note
```

For a plain `sylo`, link it from a folder on your `PATH`: `ln -s "$PWD/tools/chat/src/sylo-main.ts" ~/.local/bin/sylo`.

- `--env`, `--url`, `--api`, `--user` and `--timeout` go before the command and mean what they mean above: it is the same sign-in, connection and
  signed session as `pnpm chat`'s, so a dev user new to a backend is signed up there as `pnpm chat` would. What follows is the command's own.
- It carries out `sylo note list`. The notes come in the frames a device's own notes list does (the client protocol's notes, rules 137 to 153), and
  the catalogue's own code reads the flags and writes the result. A note a newer one replaced is left out and a private one is marked, as in the
  chat. The line for the next page starts with the program and the options you gave, so it runs as it is.
- Every command's help page prints, with no connection. Running a command it doesn't carry out says that nothing was run (`not_here`): the
  protocol has no frame that runs a command, and nothing here stands in for your Sylo's own checks or a device's approval.
- The result goes to standard output, everything else to standard error. It exits 0 when done, 1 when the command failed or was not run or your
  Sylo didn't answer, 2 for a line or an option it can't take or no usable token or device, and 3 when your Sylo speaks a newer protocol.

## Environments

| `--env` | Connects to | Signs in with |
|---|---|---|
| `local` (the default) | `ws://127.0.0.1:8787/connect`: the edge from `pnpm dev` | A dev token; or, given a local backend's address (`--api http://127.0.0.1:8080` or `SYLO_API_URL`), dev sign-in there |
| `staging` | Staging's edge | Dev sign-in at staging's backend, whose address comes from `--api` or `SYLO_API_URL` (the repository variable `STAGING_API_URL` holds it) |
| `dev` | The dev environment's edge ([`docs/ops/dev-environment.md`](../../docs/ops/dev-environment.md)) | Dev sign-in at dev's backend: `--api`, `SYLO_API_URL`, or the address `pnpm dev:deploy` keeps in `~/.sylo/dev-env.json` |

`--url` connects to another `ws://` or `wss://` address with the environment's credentials. `--api` and `SYLO_API_URL` take `https://`, or
`http://` on this computer only, since a sign-in and a session's secret cross it.

On a server of a person's own (`apps/selfhost`), `SYLO_CHAT_SERVER` gives the key id of the server's identity key (base64url, what its proof names): the
dev device's every head then names that server, as the server requires (crypto objects spec, rule 367). Such a server takes a dev device only when it signs
as staging (its `STANDALONE_ENVIRONMENT`), and signs no dev user in: the image's `walk` trial signs its person in by the printed code and keeps the session
where this client keeps its own.

## Dev users

`--user` names the dev user. It defaults to the `SYLO_DEV_USER` environment variable, else `dev-me`: set `SYLO_DEV_USER` to your own.

**Dev tokens** (local), for a dev user's plaintext Sylo, which holds test data only:

```
pnpm --filter @sylo/chat dev-users --env local <user id>...
pnpm --filter @sylo/chat dev-users --env local --dev-vars [<user id>...]
```

It adds each user missing from `~/.sylo/dev-tokens-local.json` with a new token, keeps every token already there, and prints the users, never a
token. The file is a JSON object from each token to its user id, exactly what the edge's `DEV_TOKENS` secret holds. `--dev-vars` writes
the file into `apps/edge/.dev.vars` as its `DEV_TOKENS` line, on one line, replacing that line and leaving the others as they were; restart
`pnpm dev` after. `SYLO_DEV_TOKEN` overrides the file with one token, for whichever user it signs in. Staging takes no dev tokens, so
`--env staging` is refused: its dev users sign in with `dev-key`, below.

**Dev sign-in** (staging, or a local backend), for an account's sealed Sylo:

```
pnpm --filter @sylo/chat dev-key --env local|staging|dev <dev user>...
```

It makes a sign-in key for each dev user missing from `~/.sylo/dev-sign-in-<env>.json`, keeps the rest, and prints
`DEV_SIGN_IN_KEYS=<json>`, the public keys the backend's variable of that name takes (public, so safe to show). A local backend takes it
from your shell; staging's is the maintainers' to set. The first time a dev user signs in, the client keeps the session in
`~/.sylo/sessions-<env>.json`; the first time it finds no account, it enrolls itself as the account's first device, kept in
`~/.sylo/dev-devices-<env>.json` with its keys in the clear. Production refuses dev devices.

## The lab device

The device holds the account's root key in a file, so removing it from the phone is not revocation in v1 (a leaked file means a lost account).

A real staging account is sealed: nothing can read or change its notes, pages, thread or to-dos unless one of the person's devices lets it. The lab
device is such a device for an agent to drive, and is joined through the normal pairing a new phone uses, so there is no backdoor and no key held
anywhere else. Staging, the personal dev environment (`--env dev`: only the edge `~/.sylo/dev-env.json` names, over wss, with an https backend; it shows its code alone, as dev has no link host) or a local stack; production refuses it, and the command refuses any address that isn't the environment's own before a
request goes out.

```
pnpm chat lab join     [--env staging|dev|local] [--api <url>] [--url <ws url>] [--label <name>]
pnpm chat lab status
pnpm chat lab export <folder> [--only thread,notes,pages,todos,activity,journal,runs]
pnpm chat lab notes | pages
pnpm chat lab note add <text> [--topic <t>] | edit <id>@<version> <text> | topic <id>@<version> [topic] | remove <id>@<version> [...]
pnpm chat lab page read <id or kind/slug> | edit|remove <id or kind/slug> --version <n> [--file <file> | --stdin]
pnpm chat lab todo done|open <id>
pnpm chat lab import <folder> [--apply]
pnpm chat lab rebuild <folder> [--draft --name <name> | --undo] [--apply]
pnpm chat lab forget
```

1. **Join** (the person, once). `export SYLO_API_URL=$(gh variable get STAGING_API_URL)`, then `pnpm chat lab join`. It prints a code
   (`K7MPQ-9WX4J`) and, on staging, the pairing link. It asks for no email, SMS or other sign-in code: a joiner has no session, the pairing
   gives it one.
2. **Approve** (the person's phone). Settings, Devices, Add a device, Type the new device's code. The phone asks "Add this device?", says a new
   device is joining the account and will hold all its keys, that it says it is "Debug terminal", and where the edge saw it; Approve asks for the
   usual Face ID or passcode. A code works for under a minute; the terminal shows a new one when it lapses.
3. **Revoke.** Remove "Debug terminal" in Settings, Devices on the phone, which ends its session and its place on the device list. The next command says it was removed and signs nothing; `lab status` says so too.

The device is a dev device (its keys are a file in `~/.sylo/lab-<env>.json`, mode 600), named in the person's device list, and signs its
session intents like any device, so each shows in their Unlock log as that device. `export` writes the folder at mode 700 and every file at
600 (`thread.json`, `notes.json`, `pages.json` and `pages/<kind>__<slug>.md`, `todos.json`, `activity.json`, `journal.json`, `runs.json`, `manifest.json`)
and prints only counts; it refuses a folder inside a git work tree, one that holds anything but an earlier export, and a link where a file goes.
`runs.json` holds each task the thread or journal names as its card opens it (title, brief, steps, outcome, its chat), and a run your Sylo no
longer keeps as the code it gave. A task's model transcript is not in it: no device can read one, and it is gone once the task ends.

The edits are the client protocol's own frames (`note_add`, `note_edit`, `notes_remove`, `page_edit`, `page_remove`, `todo_op`). A note or page is
changed under the version you name, taken from `lab notes` or `lab page read`, so one that moved on since you read it is refused (`changed`) and
nothing is written. `import` only shows what it would change until you pass `--apply`, and it changes only what you edited in the export folder
and your Sylo still keeps at the version the export read: a new note (one with no id), a note or page whose words you changed. Anything changed
since is left alone and counted, so an old export never writes over newer work. It cannot make a page that doesn't exist, since a device doesn't.

`rebuild` rebuilds the notes from a list someone reviewed, `rebuild.json` in an export folder of this account: `{"note", "version", "text"}`
rewrites a note under its id (an `"about"` there sets its subjects, `[]` none), `{"note", "version", "drop": true}` removes one, `{"text", "about"}` adds one, and `{"address", "version", "drop":
true}` removes a page so the page pass writes it again from the notes. A rewrite is a removal and an immediate put-back under the same id
(`note_restore`), so who wrote the note, when it was first kept and the sources it cites stay; an addition is the person's own (`note_add`). Removing a note cuts what cites it from every page, and a page left with nothing goes,
so the pages a rewrite touches are written again by the page pass; a page to drop is removed first, and one already gone is counted.
What is already as the list says is passed over and anything changed since the export is left alone and counted, so a list runs twice to
the same end. `--draft --name <name>` writes a first list from the export: each note your Sylo or an import wrote, said of the person by
name, and the notes that hold more than one fact or read as an errand's results marked `"review"`, for whoever reviews it to split, rewrite
or drop. `--undo` plans putting back the notes of an export taken before the rebuild (a note gone for good comes back as the person's) and removing
the notes its plan added.
Take an export first and keep it: it is the way back.

The server's Activity log records a device's vault actions and your Sylo's own edits, not a device's note or page edit, so what this terminal
changed is kept, with no word of content, in `~/.sylo/lab-journal-<env>.jsonl`.

A join cut short (the head was stored but the answer lost) keeps its keys marked pending, and the next command finishes it when the device is
listed or says it didn't finish; `lab forget` clears it.

## People flows

`pnpm chat people <step> [--env staging|dev|local] [--user <dev user>]` makes a dev user a scripted person of the People flows: it sets up
the account's own record (a `peers` epoch, its card, the first line statement) and a card, makes and looks at invites, joins, completes
links, labels, updates its card, removes, blocks, answers "Not them", stops all sharing, and lists what the backend shows the account, so
that a second dev user can check a removal left it seeing exactly what it saw before. On staging and dev it also sends, reads, answers and
takes back requests and questions through each one's own Sylo, mutes and reports, and `requests-run` tries the whole path between two dev users.
There the steps run as `bench-…` and `dev-…` users alone. `pnpm chat people --help` lists them;
the maintainers' run sheet for two accounts, which says what a run needs on staging, is `people-harness.md` in `docs/ops`. `chats-run` puts
each of two dev users on a scripted phone and runs a chat between them, a lock-out and a block among its steps; its run sheet, with the local stack it
runs on (`pnpm dev:chats-stack`), is `chats-run.md` in `docs/ops`.

## Files

Everything the client keeps is in `~/.sylo`, by environment:

| File | Holds |
|---|---|
| `dev-tokens-<env>.json` | Dev tokens, by token |
| `dev-sign-in-<env>.json` | Dev users' sign-in private keys |
| `sessions-<env>.json` | Dev users' session secrets |
| `dev-devices-<env>.json` | Dev users' devices: each account's keys, in the clear |
| `echo-host-<env>-<user>.json` | The id and secret the dev user's echo host links with |
| `lab-<env>.json` | The lab device's keys in the clear, its chain pin and its session secret |
| `lab-journal-<env>.jsonl` | What the lab device changed: a verb, a kind, an id, an outcome, a time; no content |
| `people-<env>.json` | Each scripted person's invite secrets, contact keys, cards, labels and pins, and the test texts they sent |
| `people-link-<env>-<user>.txt` | The link of the user's newest invite, which opens it |
| `chat-state.json` | Where you left off, per address and user: content-free |

All but the last are secrets: never print, paste or share them. [`docs/ops/secrets.md`](../../docs/ops/secrets.md) says what each opens and
who should be able to read the folder.

## Checking error reports

`pnpm --filter @sylo/chat errors:check --env staging --glitchtip <https address>` has the dev user's Sylo throw an error holding a
fresh canary, then reads the event back from our GlitchTip and fails if the canary is in it. It needs a GlitchTip API token
(`~/.sylo/glitchtip-api-token` or `GLITCHTIP_API_TOKEN`); `--help` lists its options.

## Tests

`pnpm test` from the root runs them with the rest. They run the client against a stand-in Sylo (`src/fake-sylo.ts`) and a virtual terminal.
