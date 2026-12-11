# The blocked, muted and contacts lists in a person's Sylo, and a `hello` between two Sylos

- **PR:** (this PR)
- **Rules:** 1112 to 1115 (new, claimed in #498); rule 253 and the `device_required` row amended in place; capability `contacts`, reserved by the people spec's rule 30 and kept out of `CAPS` until its code lands (lane PR 13), no new minor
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
from the backend at each activation.

**A `hello` (rules 1114 and 1115).** `peer_send` asks the person's own Sylo to send one, answered by `peer_result`: `sent`, `waiting`
or the code that refused it. A Sylo with no `peers` secret answers `no_keys` and sends `rekey`, and the device signs a sub-intent that
names `peers`; the Sylo keeps that secret for the one send or the one opening pass, at most a minute, and a device releases it for
opening at most once in ten minutes and only while something is openable. The connection's own rate is `rate_limited`, apart from the
day's `reach_limit` and `send_limit`. A web device's `peer_send` is answered `full_device_required`. A `hello` that came is told to full devices as `peer_item`, and the newest 50 are read with `peer_items_get`, which a web device is answered `full_device_required`. It is no
message: it enters no thread and no prompt, and raises no alert.

**In `CAPS` with its code.** As with `chats`, this text lands alone first and the name stays out of `CAPS`: `ADVERTISED_CAPS` is every
named capability, so a build made between the spec and its code would say `contacts` with no code for its frames. The code adds the name,
its lowering, the codec's refusals and the frames' member tables.

**What it changes for people.** Nothing on production, where the route is refused. On staging, a block made in Settings holds in the
person's Sylo at once, and two test accounts can send each other a `hello`.

**Lab and default:** the same but for the sender's reach of the day, 1000 in lab and 100 otherwise (the people spec, rule 42). The
lists and the receiver's side are the same in both.

**Vectors** (to come with the code): each frame read and written; `contacts_set` with a list it doesn't know, an account a byte short, a
`pin` on `blocked`, a missing `pin` on `contacts` and a pin past 2048 bytes (`invalid_frame`); `peer_send` with another kind
(`invalid_frame`); every frame refused or not sent on a connection without the capability; and a companion's `contacts_set` and
`peer_send` (`device_required`); and a web device's `peer_send` and `peer_items_get` (`full_device_required`).
