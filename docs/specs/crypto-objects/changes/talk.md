# Talk: the keys of a person's chats with people, and the objects a chat is made of

- **PR:** (this PR)
- **Rules:** new rules 371 (the epoch name `talk-box`), 372 (the talk secrets), 373 (the talk record), 374 (which record a device uses), 375 (the talk
  card), 376 (checking one), 377 (a chat's name and running hash), 378 (the key set), 379 (the message), 380 (the removal), 381 (the card entry), 382
  (the alert) and 383 (talk and a rotation), claimed in #498. Rules 10, 17, 25, 28, 32, 35, 49, 62, 64, 121, 122, 199, 253, 290, 340, 357 and 367
  amended in place, and the Operations, Errors, Extension points, Security considerations and Vectors sections. Five new codes: `card_conflict`,
  `held_broken`, `wrong_chat`, `entry_broken`, `card_void`. Text only
- **Deep-gated:** yes

Two people write to each other from their own devices (the chats spec). Their devices need a key that other people can seal to and check, that a new
phone of theirs gets by itself, that a browser and the servers together can't open, and that a lock-out turns. This change adds it, and the objects a
chat keeps.

**The talk record is sealed twice.** Outside it is a vault record like any other, so it needs no new scope, no new route, and no older app ever asks
for it. A browser holds the secrets of `vault`, so inside, the two secrets are sealed again under an epoch of `talk-box`, which a browser never holds.

**`talk-box` is a name in a head and nothing else.** An updated full device adds one epoch of it, in a plain head. The name is kept out of rule 25's
table on purpose: an intent, a receipt, a scope wrap or a transfer that names it is refused as before, by old code and new. Nothing is stored under
it.

**Why not a key straight from the root key.** Then a lock-out done by an app that isn't updated would have lost the person's older chats, since that
app wipes the old root key and knows of nothing to seal again. With an epoch, every build that can lock a device out already gives the name a new
epoch and a link, whatever the name is (rules 64 and 340). The test `a_rotation_by_a_build_that_does_not_know_a_scope_keeps_its_old_epoch_readable`
(`crypto/core/src/rotate_tests.rs`) shows it. It passes on the core this change starts from, and on `a63e7fb060`, the first with `peers`.

**A record proves nothing.** Whoever holds a `vault` secret can write a record of this kind. A device signs, and has others seal to it, only with a
record whose public keys the identity key it has now has signed in the newest card. A card of a replaced identity only vouches for what is old.

**Numbers compare the count of lock-outs first,** then the card's own number, everywhere: at the backend, in a contact's hold, in a chat's log and in
what a phone keeps for its lock screen. That count is only the card's own word, and an old key can sign any. So a card counts as someone's newest only
when the count is the one their chain or line has reached.

**A lock-out never waits for any of this.** A talk record that is missing or doesn't open stops no step of it.

## What was wrong before

Rule 357 said that a core that predates a scope refuses a head that lists one. No core ever did: `is_bundle_scope` (`crypto/core/src/check.rs`) has
taken any well-formed name since the first core (`5498174a05`), as rule 64 says, and the vector `bundle-tolerates-unknown` holds it. The first `peers`
epoch does wait for every full device's version, for another reason: the card made with it needs the line (the edge-to-backend API spec, rule 203).
Rule 357 and `changes/peers.md` now say so. Two places in the app repeat the old sentence, and PR 2 corrects them:

- `apps/app/src/core/people/own-line.ts`, the comment of `coresKnow`. The wait itself stays.
- `apps/app/src/core/device/update-required.ts`, the second paragraph of its header, `UNKNOWN_SCOPE_CODE`, `NAMES_PEERS`, `namesPeers` and
  `predatesPeers`. That case never comes from the scope's name, so it can go, with its test and the `met` argument of its callers.

## Where TypeScript meets a scope name in a head

Read for this change. None trips on a name it doesn't know. PR 2 tests every row with a head that lists `talk-box`, but the last, `routes.ts`, which
it tests with the name itself.

| Place | What it does with the name |
|---|---|
| `apps/api/src/core-wasm.ts`, `apps/api/src/v1/epochs.ts`, `apps/api/src/v1/chains.ts` | Passes it through, or looks up the scope it was asked for |
| `apps/api/src/v1/bundle.ts` | Counts distinct names: a plain head that brings a chain past 240 is `quota_exceeded`. So an account at that number can't add `talk-box`. It has no chats until it has room, and the device says so |
| `apps/api/src/v1/scope-wraps.ts`, `apps/app/src/core/device/app-device.ts` (`WEB_HOLDABLE`, `WEB_SCOPES`, `epochsAdded`) | Filters by the names a browser may hold: `talk-box` must not be added |
| `apps/app/src/core/device/app-device.ts` (`GENESIS_SCOPES`, `missingScopes`) | The names every account starts with. `talk-box` stays out, since it is added later and only once |
| `apps/app/src/core/devices/records.ts` | Reads by the scope asked for |
| `apps/edge/src/sylo-keys.ts` (`listedEpochs`) | Looks up the scopes an intent names |
| `apps/keyrelease/src/person.ts` (`leftForRotation`) | Compares by name what it holds: it holds none of this one |
| `packages/protocol/src/api/routes.ts` (`SCOPE`, `INTENT_SCOPE`) | The names a record, a blob or an intent may have. **`talk-box` must not be added:** that is what refuses a record under it |

No app drops an epoch today: nothing passes `dropScopes` or `dropEpochs` but tests. Rule 371 says a device never drops one of `talk-box`, and PR 2 has
the core refuse it in what a rotation is told to drop.

## What the code PRs must add

- **PR 2, the core's keys:** `talk-box` as a name of its own beside `SCOPES`, taken in an epoch entry and a link and nowhere else, left alone by a
  take-in and never dropped; the kind `talk` among the vault's; `derive_talk_keys`, `seal_talk`, `open_talk`, `make_talk_card`,
  `verify_own_talk_card`, `verify_talk_card`; the places above. Its `make_talk` and `open_talk` give public keys and keep nothing.
  A held card that fails is `held_broken` (rule 376), before anything calls the check.
- **PR 3, the core's chat objects:** the operations of rules 377 to 382, `check_key_set` among them, and the talk handle (rule 374), which `make_talk`
  and `open_talk` then give. Also what rule 383 needs of a rotation: the secrets and the card made with the new root key and kept with it, and the
  record made from them once the head is stored. It raises the core's version (`CORE_VERSION`) from 4 to 5: builds at 4 exist that have no
  `make_talk`, so 4 tells nothing about chats.
- **PR 4, the backend, or a PR after it:** `get_people_self` also answers `tip`, the line's newest statement (the backend API spec, rule 239), in the
  same snapshot as `first`. The talk card stays when a line starts over: the device sends the next one.
- **PR 5, the chat's object:** it checks what is signed with the module's calls that take no secret, before it stores anything. Entries
  (`verify_card_entries`): it keeps what the last check gave and goes on from it, takes a run whole, and holds each entry's account to its own two,
  which the core can't tell from entries about one account alone. It gives the first id and the newest statement of the account the entry is about,
  and of no one else: with a first id for the other person that has changed since, the core refuses every entry (`contact_mismatch`), this person's
  too. Another statement at that number is `contact_mismatch` and a line that ends before it `stale_line`: both are the chats spec's `wrong_line`. The
  object itself holds the card's count, and the last statement its entries carried, to what it was told: a false one past that number passes the core.
  Told of none, it takes no entry. It asks the own object once, runs both checks again, and only then refuses (the chats spec, rule 13). What it keeps
  of the line changes by rule 15 there: the counts and numbers only go up, and another first id comes only by an answer it asked for. The cut is the
  object's own to hold: to its messages (`wrong_cut`), and an `own` one to the account's newest message under an earlier card that isn't removed, by
  the card number it keeps for each (`behind`). The core never compares the cuts of two cards. Key sets (`check_key_set`): whether one is due, and
  whether its cards and its entry are in the log and the newest there, is the object's own to check. Removals (`verify_removal`): under the sender's
  newest card in the log. It can't check a message's signature, which is sealed, nor find a wrong secret in a set: the person who finds one says so
  (the chats spec, rule 11).
- **PR 6, the person's own object:** it tells a chat the count of lock-outs of the chain it pinned, and the first id and the newest statement of the
  account's line as the backend answers them, never from a card or an entry. At each rotation head it pins it tells every chat the count at once, asks
  the backend again, and tells the statement when it has it. A line started over changes the first id with no rotation, so when a chat asks again, an
  answer more than 10000 ms old is not enough. It passes an alert on whole, 2304 bytes, and has nothing that opens one.
- **PR 7, the app:** the first epoch, which looks first whether the name is listed, since `headAddingEpochs` adds one even then; the record and the
  card; two devices at once; an epoch that isn't the person's, shown as a reason to lock out, once its own clock, an unknown KEM and a root key that
  no longer gives the chain's current identity are ruled out (rule 371); a contact's card kept only once the pin stands at its count of rotations, and
  a held card that has gone bad (rule 376); rule 383, stopped at every step. Before any of it, and before it shows a chat, it checks that this
  device's own core is native and reports version 5 or above. Below that it adds no epoch, makes no record and no card, locks a device out as a build
  before this change does (rule 383), and says to update. It doesn't ask what the other devices report (rule 371).
- **PR 7 and a lock-out:** the app begins the rotation with word that the account has a talk card, and seals the device the rotation gives, which
  holds the next talk keys, before it posts the head. Once the head is stored, at every start and every retry, it asks `rotated_talk`, stores the
  record, sends the card, says `talk_stored` and seals the device again. The record is sealed anew each time under one id, so a version 1 the backend
  has already is this record. `no_current_epoch`: it adds the first epoch of `talk-box`, then goes on. `card_taken`: another device came first, so it
  deletes its own record, says `talk_stored` and uses the one taken (rule 374). When none wait and there is no card under the new identity, it makes
  one with `make_talk`. An older build can't reopen the device while keys wait (rule 367).
- **PR 7 and a line started over** (rule 357): the device that starts it over first makes the next talk card, with the next `n`, though the identity
  is the same. Then it publishes the first statement. Where the backend holds no line to take a card under, the card goes right after the statement.
  The log takes the new line only with a newer card (rule 381), so without one the chat stays stuck. The app keeps a note, over a restart, that the
  account has a newer card than its chats may have.
- **PR 7 and what the check of a log needs later:** the app keeps, for each contact, the pins it held before, each with its first id, number and
  statement, and the statements it walks when a pin moves. They stay when the person removes a contact, since linking again shows the same chat (the
  chats spec, rule 25). The contact's card goes.
- **PR 8 and what the phone keeps** (rule 199): the list, each chat's log and messages, the read places and what waits to be sent are sealed under
  `vault`, on a store of their own that no backup of the phone takes and that has no size. Rule 199 says what that means for the person: opening it
  asks them nothing, a restart shuts it until the first unlock, and a locked phone's alerts don't need it. Nothing a Sylo or the relay sends takes the
  place of what the phone checked. A start that finds no sign-in wipes none of it: only a sign-out, another account or a removal does.
- **PR 8, the engine, and a newer card:** it puts the newest card, and after a line started over the new line with it, in every chat, and only then
  clears the app's note. A device that finds the new line missing in a chat, and the newest card there already, makes the next card first (the chats
  spec, rule 18). Once the two linked again, the other person's device puts the entry in if it isn't there, and its own person's entry with the new
  `other`.
- **PR 8 and whose line it is** (the chats spec, rules 21 to 23): for its own person the app gives the check its own line's first id and newest
  statement, and the first id and the newest statement of an earlier line, as far as `verify_own_line` passes it on its chain cut after one of its
  heads. For the other person it gives the pin's first id, number and statement, and those of the pins it held before, each good no further than its
  statement. They go in oldest first, the line of today last. It gives the statements it kept at every check until the log reaches the pin. When a pin
  or its own line moves, it checks each log it kept again, with no entries, and asks `card_good` again for the messages. `card_good` always gets every
  line; the check gets a new one only once the log has it. A log past its pin makes it ask for the record before it seals. A check that refuses names
  no place, so the app gives fewer entries until one passes. A beginning it can't bear out hides its messages and stops nothing; an entry of a new
  line that isn't in yet is waited for, and brought. The words for both are in rule 23 there. With no pin it takes the check's `other` only when its
  own person's newest card in the log has the count of rotations its own chain has: the core drops `other` only when the reader's count is the higher
  one, so the app compares the two itself (rule 21 there). It seals to a card from the log only on a line with `held`, at a statement no higher than
  that (rule 20 there). `card_good` takes the hashes up to the furthest cut of the cards after the message's.
- **PR 8 and a cut** (the chats spec, rules 18 and 21): the app keeps a chain of running hashes it worked out itself, and names only those in a cut,
  `own` or `brought`, never one from an entry or an answer. Reading back, it ends at an earlier entry's cut only when that names its own chain's
  running hash. With a `brought` entry of the same card in, it gives `card_good` the log as checked before that entry, since the core drops that
  entry's cut once the `own` one is in. After `log_moved` and `behind` it reads on and works the cut out again; when `behind` meets the same cut
  twice, it names the place it began to read at. It asks `card_good` about the newest message under each card, and again whenever an entry with a card
  comes in. It doesn't ask while the furthest later cut is past the newest message it has: the core answers `card_void` for hashes that don't reach
  that cut, which here only means that they aren't in yet.
- **PR 10, alerts:** the core has the way out for the alert secret, sealed with the people the phone knows to the key it keeps for its notification
  code (rules 374 and 382: `seal_alert_keys` on a talk handle), and the call that opens the item and an alert in one step, for native code alone. Left
  for the phone build: the app writes the item, with each contact's identity, the number of their newest card and their name, as it checked them
  itself, and says `chats` with its push token (the backend API spec, rule 106) only in a build that opens alerts. The notification code never writes
  a number it read in an alert (rule 382). `CORE_VERSION` stays 5: no other device meets the item.
- **Production doesn't turn lock-out on before the build that carries PR 7 and PR 8.** PR 7 makes the next talk card at a lock-out, and PR 8 puts it
  in every chat. With only the first, a lock-out there still leaves the person's chats waiting with no device that can end it. The comment on the
  lock-out switch in the app's `release.ts` says so.

## For groups, later (PR 17)

Not rules of this change. Two things that spec must keep to:

- When a member locks a device out, the others leave that member out of the next key set on the word of a **signed line statement** (rule 356), never
  on the object's unsigned word. Otherwise a server could take anyone out of a group's keys.
- A member who comes back, or who joined in the gap, gets the secrets they missed **only for the time they were a member**, which the signed log says.

## Two lines for AGENTS.md

This change adds two lines to AGENTS.md. Hamed approved both on 23 December 2026:

- **Pillar 4, after the sentence on a change to the Vault:** "A `talk` record (crypto objects rule 373) is written, and one whose card was never
  published is deleted, without that confirmation: it holds the keys of the person's chats with people, and is no login, no card and nothing that
  fills." *Why:* a device writes it by itself at its first start and after a lock-out, and deletes its own when another device's card was taken first.
  A Face ID prompt there would ask the person about something they didn't do. A record nobody confirmed can't harm, since a device uses one only if
  the identity key signed its card (rule 374).
- **Pillar 5, after the sentence on `PhoneCall`:** "A chat's own object (`Chat`) may hold that chat's sealed messages and sealed keys and the plain
  facts the chats spec's rule 3 lists, and nothing that opens any of them." *Why:* a chat belongs to two people, so it can live in neither one's
  object.

## Vectors

In a file of their own, `crypto-objects-talk/v1.vectors.json` (spec name `crypto-objects-talk`), written by `crypto/vectorgen/crypto_objects.py` with
PRs 2 and 3. No existing case changes. The Vectors section lists the cases.
