# Web talk: a browser's chats, from talk wraps, and the talk card turned when one leaves

- **PR:** (this PR)
- **Rules:** new rules 389 (talk wraps), 390 (a web device's talk secrets) and 391 (a talk card's `head`, and the turn a leaving web device owes),
  claimed in #498. Rules 251, 252, 253, 255, 256, 257, 258, 371, 373, 374, 375 and 382 amended in place, and the Operations, Extension points,
  Security considerations and Vectors sections. Two new operations, `seal_talk_wrap` and `open_talk_wrap`; `derive_talk_keys` takes `alert`
  optionally. No new error code, tag or critical extension; one non-critical `ext` member on a talk card, `head`. The vectors came with the core
  (multiplayer phase 3, PR 15b), which also fixed the at-rest seal's bytes in rule 390
- **Deep-gated:** yes

A person may give a browser that is one of their web devices their chats with people (the chats spec, 1.7, rule 55). Up to now a browser could
read the `talk` record and found a box it couldn't open (rule 373), so a browser and the servers together opened no chat. This change hands
such a browser the talk secret itself, and says plainly what that gives up.

**Talk wraps (rule 389).** A full device seals the talk secret `t` of each talk record to the browser's own recipient, as it seals a scope epoch
in a scope wrap (rule 256), under the context `talk-wrap`, with the account, the device and the record's number. The payload has `t` alone:
never the alert secret, never the box, never `talk-box`. The approver posts a wrap of every record it opens at the pairing, when the person left
the browser's chats on; every device that makes new talk secrets posts a wrap of them for each listed browser whose record says `talk`; and a
device that finds one missing posts it. A transfer still carries no talk secret (rule 255). Anyone with the public key can write a wrap, so a
wrap's secret is used only where its `pk` and `spk` match a card the identity key signed (rules 374 and 390). A full device wraps only under the account's newest
talk card it holds, and nothing while that card's `head` is past its own chain (`stale_bundle`): a chain behind the head that dropped a browser
still lists it.

**What the browser does with them (rule 390).** It keeps them in its key page, sealed at rest under a third purpose, `talk`, from the same PRF
output as `unlock` and `vault` (rule 252), opened only after an unlock and forgotten at a lock. Its talk handle answers what a full device's
does, groups included, but for sealing the alert secret for a phone's notification code, which it doesn't have. It signs alerts with its talk
signing key, which needs no alert secret. It makes no talk secrets, record or card, since a card needs the identity key.

**The turn (rule 391).** When a web device leaves, removed, retired or past its `until`, the full device that signs the head that drops it makes
the next talk secrets and card under the same identity, with the next `n`, posts wraps of them for the browsers still listed, and puts the card
in every chat, as after a line started over (the chats spec, rule 18). So the next key set in each chat is sealed to nothing the leaving browser
holds. A card now carries the non-critical `ext.head`: the `seq` of the newest head its maker had verified. A full device that finds a web entry
listed at or after the newest card's `head` and missing from the newest head makes the turn itself, so a head that an older build signed is
turned by the next device of this change. A card with no `head` counts as 0, so an account turns once on its first device of this change if
any web entry ever left. Taking a browser's chats back while it stays listed turns the card the same way, by the device that does it, and keeps from that browser only
what is sealed after the turn: it stays listed with its passes and every secret it opened, so removing it is what ends its reach. A key page,
which can't read its own `device` record, learns that its chats were taken back from an answer with no talk wrap at all, wipes what it holds,
and refuses any wrap for that device's id after; the same browser paired again is a new device and may be given chats anew. A browser
that never held talk secrets refuses nothing, which is acceptable: planting a wrap needs a real talk secret, which only a full device has, or a
browser that left and works with the server, and a planted old secret opens only old chats in the person's own browser. After a rotation by a build of change `talk` that makes a card with no `head`, the first device of this change turns
the card once more, harmlessly and once. No verifier
refuses a head that no turn followed, and none of it holds up a removal.

**What changes for a verifier.** Nothing: no rule of the head's checks, the card's checks (rule 376) or a key set's reads `head` or a talk wrap.
A reader that doesn't know `head` ignores it (rule 93).

**What it gives up, said in Security considerations.** For a browser the person gave their chats, the second seal (rule 373) no longer stands
between it and the chats: whoever can open its key page, or a script injected into the key page while it is unlocked, holds every talk secret of
the account, and with the servers' help reads every chat of the person's from its start. A browser that left keeps what it took; the turn shuts
what is sealed after it. The background key a copy of the browser's profile holds gets passes from the person's own object (the chats spec,
rule 6) and so sealed bytes and whom the person chats with, never a word.

**The cases, with the core (PR 15b), in the talk file.** `seal_talk_wrap` and `open_talk_wrap`: a wrap that opens; another account, device or
number in its context (`wrong_context`); a payload with an `alert` member, with another member, and not canonical (`invalid_object`); a recipient
that isn't a key of KEM `32` (`invalid_key`). `derive_talk_keys` with `talk` alone, giving the `pk` and `spk` of the case with both. A talk card
with `head`, which `verify_own_talk_card` and `verify_talk_card` take as before. Also another recipient (`wrong_recipient`), a payload of
another type or with a short secret, and bytes that are no envelope. The `talk` purpose's seal at rest, which doesn't open as `unlock`'s or
`vault`'s, nor as another number's, has no operation in the table, as no seal at rest of rule 252 has: the core's tests hold it, with the seal's
associated data now fixed in rule 390 (`rotations` and `n` as four big-endian bytes each).
