# Talk: the keys of a person's chats with people, and the objects a chat is made of

- **PR:** (this PR)
- **Rules:** new rules 371 (the epoch name `talk-box`), 372 (the talk secrets), 373 (the talk record), 374 (which record a device uses), 375 (the talk
  card), 376 (checking one), 377 (a chat's name and running hash), 378 (the key set), 379 (the message), 380 (the removal), 381 (the card entry), 382
  (the alert) and 383 (talk and a rotation), claimed in #498. Rules 10, 17, 25, 28, 32, 35, 49, 62, 64, 121, 122, 253, 290, 340 and 357 amended in
  place, and the Operations, Errors, Extension points, Security considerations and Vectors sections. Five new codes: `card_conflict`, `held_broken`,
  `wrong_chat`, `entry_broken`, `card_void`. Text only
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
what a phone keeps for its lock screen.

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
- **PR 3, the core's chat objects:** the operations of rules 377 to 382, and the talk handle (rule 374), which `make_talk` and `open_talk` then give.
  Also what rule 383 needs of a rotation: the secrets and the card made with the new root key and kept with it, and the record made from them once the
  head is stored. It raises the core's version (`CORE_VERSION`) from 4 to 5: builds at 4 exist that have no `make_talk`, so 4 tells nothing about
  chats.
- **PR 7, the app:** the first epoch, which looks first whether the name is listed, since `headAddingEpochs` adds one even then; the record and the
  card; two devices at once; an epoch that isn't the person's, shown as a reason to lock out, once its own clock, an unknown KEM and a root key that
  no longer gives the chain's current identity are ruled out (rule 371); a contact's card kept only once the pin stands at its count of rotations, and
  a held card that has gone bad (rule 376); rule 383, stopped at every step. Before any of it, and before it shows a chat, it checks that this
  device's own core is native and reports version 5 or above. Below that it adds no epoch, makes no record and no card, locks a device out as a build
  before this change does (rule 383), and says to update. It doesn't ask what the other devices report (rule 371).
- **PR 10, alerts:** the alert secret sealed for the phone's notification code (rule 374).
- **Production doesn't turn lock-out on before the build that carries PR 7.** Until then a lock-out there leaves the person's chats waiting with no
  device that can end it. The release list of the lock-out switch gets this line with PR 7.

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
