# The chats list on the server: an entry for every chat, the rest by page, and a backfill

- **PR:** #4193
- **Rules:** 1105 to 1107 (new); 53, 90, 91 and 92 read with them; capability `chats`, in `CAPS` with its code (lane PR 17), no new minor; `MAX_HELLO_CAPS` 88 to 96
- **Deep-gated:** yes (sealed storage)

Multiplayer phase 0 (the people spec, [`../../people/v1.md`](../../people/v1.md)). Groups must show on every device of the person's, and the
server kept no list of chats: only each side thread's title, pin and archive (rules 89 to 93), at most the 500 changed most recently in a sync,
with no way to read the rest (rule 92). A device built its list from the messages it held and those marks, so a fresh device with many side
chats showed some out of order, and with no start time.

**The entries (rule 1105).** The server keeps a chat entry for every chat but the main one: `kind` (`side` now; `group` and `direct`, which the
people spec reserves for phase 3, never written by this version), `id`, `made`, `last`, and the title, pin and archive it already keeps, sealed
under `conversation` in its own storage as those are. A side entry is written when the first message of a side thread is stored. Once the
backfill is done, a `thread_set` on a side thread with no entry (one titled or pinned before its first message) writes one at its mark's time,
as the backfill does, whether or not a connection that speaks `chats` is open: the change is then sent as `chat`, which settles a device's change
on a connection sent only `chat` (rule 93), and a later sync, which holds entries in place of marks, still lists the thread. Deleting one
message fits its thread's entry to the messages left in the same step (or to its mark's time, or removes it), so no deleted message's time
stays beside the thread's id; a device reads the new times at its next sync. Once the
backfill is done, to a connection that speaks `chats` the server sends `chat` where it sent `thread`, and the sync holds the 500 entries with the newest `last`. A client
skips a kind it doesn't know, and orders the list itself: the main chat, groups, side chats, the pinned first, then newest.

**The rest (rule 1106).** `chats_get` with `limit` and `before` reads the entries past those the client holds; the server answers `chats_page`
with `entries` and `more`. A sealed server without keys holds it until a session brings them.

**The backfill (rule 1107).** The first time the server holds `conversation` keys after it takes the capability, it writes an entry for every
existing side thread from its stored messages and marks, `made` from the thread's first message, records that it did, and does it once. A
connection whose sync came before that gets `thread` and no `chat` while it stays open, a `chats_get` meanwhile is held until the backfill is
done, and a client builds its list as before until a sync holds a `chat`.

**In `CAPS`, with its code.** The spec landed alone first (lane PR 9a, #4101), with the name reserved and kept out of `CAPS`: `ADVERTISED_CAPS`
is every named capability, so a build made between the spec and its code would have said `chats` with no code for `chat` or `chats_page`. The
code (lane PR 17) adds `chats` to `CAPS` with its lowering (`chat` and `chats_page` are types a connection without it doesn't define), the codec's
refusal of `chats_get` from such a connection, the session's events and `chatsGet`, and the edge's entries. The named capabilities had filled
the 88 places a `hello` had by then, so a `hello` may now name 96 (`MAX_HELLO_CAPS`): an edge published before this change refuses a hello
that names more than 88, so the edge ships before an app that names `chats` (`docs/ops/release-order.md`), and the connection's 2 KiB
attachment still holds the 96 with the longest names and the connection's `chats` mark (`caps-wire.test.ts`).

**A page's own limit.** A `chats_page` carries at most 200 entries, whatever `limit` asked: 500 of the widest entries (a 16-letter kind, a
64-character id, an 80-character title of three-byte letters) would not fit `MAX_FRAME_BYTES`, and 200 do. `more` says the rest follow, so a
client asks again from the oldest it holds. Rule 1106 says so in place.

**How much a connection may ask.** The server answers at most 120 `chats_get`s from one connection in any minute (24,000 entries at 200 a
page). One past that is not dropped: it waits, the connection's only one, and is answered as soon as the minute lets one more through. Dropping
it would strand a large account, since every new connection's sync starts the client's paging over from its newest 500 with a fresh minute, so
a client that hit the limit would stop at the same place on every sync. A device asks the next page only once the last has come, so it never
has more than one outstanding: it reads every entry, at most 24,000 a minute, and never meets a drop. One asking over and over is bounded all
the same: any `chats_get` it sends while its one waits is dropped unanswered (`chats_page` has no member for a refusal, and adding one would ask
every client to read it for a case an honest client never meets), so it costs at most 120 answers and one waiting `chats_get` with its timer a
minute. A drop is written at most once a minute for each connection, to Workers Logs only, never the person's own record, so a device asking over
and over can't push out the diagnostics they need. The `chats_get`s held for keys are the newest 16; a connection's held and waiting ones go when
it closes, so no page is read for a device that left. Rule 1106 says both in place.

**What it changes for people.** Nothing until PR 17. Then: side chats in the right order with their start times on every device, and the list
complete past 500. Servers learn nothing new: the entries are sealed, and their times are those of messages the server already holds.

**Lab and default:** the same; the list is the person's own and no gate reads it.

**Vectors.** `chat` of each kind and of a kind this version doesn't name (read, for the client to skip), `chats_get` with and without
`before` and past its `limit`, a `chats_page`, and each frame refused or not sent on a connection without the capability.
