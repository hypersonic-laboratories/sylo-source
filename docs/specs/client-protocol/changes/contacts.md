# The blocked, muted and contacts lists in a person's Sylo, and a `hello` between two Sylos

- **PR:** #6155
- **Rules:** 1112 to 1115 (new, claimed in #498); rule 253 and the `device_required` row amended in place; capability `contacts`, reserved by the people spec's rule 30, in `CAPS` with its code (this PR is the code; #4739 was the text), no new minor; `MAX_HELLO_CAPS` still holds it (160 since #5928; 121 named with `contacts`)
- **Deep-gated:** yes (the server opens sealed items under a scope a device releases)

Multiplayer phase 0 (the people spec, [`../../people/v1.md`](../../people/v1.md), version 1.1). One person's Sylo can now put a sealed item
into another's, and the receiver's Sylo must decide, while it holds no key, whether to take it. For that it keeps three lists of account
ids in the clear, and devices need frames to write them. The same capability carries the one item this phase has, a `hello`, so that the
route can be proven from end to end on staging.

**The lists (rule 1112).** The sync of a device's connection holds a `contacts` frame with the size of the blocked, muted and contacts
lists, the contacts whose keys moved or changed, or whose line the Sylo walked ahead of the pin (a device then signs the pin again), the epoch of the account's own card, the account's test pairs, the number of items the
server could open now and the count of items that didn't open. Items held under a `peers` epoch also count, by key id, among the
waiting items a device already hears of, so no `peers` epoch is dropped while one waits. `contacts_get` reads a list by page, answered by `contacts_page`. An entry of the contacts list carries the
pin a device signed (the crypto objects spec, rule 349).

**Changing a list (rule 1113).** `contacts_set` adds or removes an account, answered by `contacts_result`. Any device of the person's
writes the blocked and muted lists. Only a pin a full device signed enters the contacts list: the server checks the pin against its own
pinned chain and refuses one that is behind, signed before a rotation of the person's own account, signed by a key the chain no longer
lists, or for an account marked changed. A device
blocks in the person's Sylo in the same step as at the backend, so a block holds from that second; the Sylo also reads the whole list
from the backend at each activation. A device's block or unblock stands for a minute against what such a read says of that account, so
a read that started before the device wrote can't undo it; after the minute the Sylo reads again and the backend's list is taken.

**A `hello` (rules 1114 and 1115).** `peer_send` asks the person's own Sylo to send one, answered by `peer_result`: `sent`, `waiting`
or the code that refused it. A Sylo with no `peers` secret answers `no_keys` and sends `rekey`, and the device signs a sub-intent that
names `peers`; the Sylo keeps that secret for the one send or the one opening pass, at most a minute, and a device releases it for
opening at most once in ten minutes and only while something is openable. The connection's own rate is `rate_limited`, apart from the
day's `reach_limit` and `send_limit`. A web device's `peer_send` is answered `full_device_required`. A `hello` that came is told to full devices as `peer_item`, and the newest 50 are read with `peer_items_get`, which a web device is answered `full_device_required`. It is no
message: it enters no thread and no prompt, and raises no alert.

**In `CAPS` with its code.** As with `chats`, this text landed alone first and the name stayed out of `CAPS`: `ADVERTISED_CAPS` is every
named capability, so a build made between the spec and its code would have said `contacts` with no code for its frames. The code (lane PR
13a) adds the name, its lowering, the codec's refusals and the frames' member tables (`packages/protocol/src/client/contacts.ts`), and a
sub-intent's scope may be `peers`. A `hello` names one more capability: `MAX_HELLO_CAPS` is 160 since #5928 raised it, and the
named capabilities with `contacts` are 121, so it still holds them.

**What the server's code leaves for later.** A Sylo on the person's computer and its relay (the people spec, rule 48; lane PR 13b): a relay
doesn't say `contacts` in `welcome.caps` yet, so its connections are sent none of these frames, a home's Sylo answers `peer_send` `not_available`, and another Sylo's `peerPut` to an account at home
is answered `busy`. The counts of waiting items by key id (rule 1112, amended in place to say so) are not told by any frame of this server yet, so the items
held under a `peers` epoch are told by `openable` alone, and a device drops no `peers` epoch while it is above 0.

**What it changes for people.** Nothing on production, where the route is refused. On staging, a block made in Settings holds in the
person's Sylo at once, and two test accounts can send each other a `hello`.

**Lab and default:** every account runs the one loop, and the route is the same for each: the sender's reach of the day is 1000 new
items for every account (the people spec, rules 31 and 42, as amended in its 1.4). The lists and the receiver's side are the same too.

**Vectors:** each frame read and written; `contacts_set` with a list it doesn't know, an account a byte short, a
`pin` on `blocked`, a missing `pin` on `contacts` and a pin past 2048 bytes (`invalid_frame`); `peer_send` with another kind
(`invalid_frame`); every frame refused or not sent on a connection without the capability; and a companion's `contacts_set` and
`peer_send` (`device_required`); and a web device's `peer_send` and `peer_items_get` (`full_device_required`).
