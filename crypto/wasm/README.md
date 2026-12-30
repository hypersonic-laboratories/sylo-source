# @sylo/crypto

The Rust crypto core (`crypto/core`) as WebAssembly, for Workers and Node: the edge Worker, your Sylo's Durable Object, the backend, the
terminal client and the key-release Worker all call it, and none of them runs a keyed operation or Sylo protocol crypto of its own.

**Surface changes since it was first published.** A change to anything below is noted here first, with what callers must change.

- **Two release modules: the Workers' and the key page's.** `sylo_crypto.wasm`, which every Worker, the backend, the web app, the extension and
  the tools load, is now built with the crate's `workers` feature and leaves out the calls a key page makes with a web device's talk handle and
  its store of chats (the client protocol's rule 1176): `Talk.openKeySet`, `makeKeySet`, `openInvite`, `openMessage`, `sealMessage`,
  `openGroupName`, `openMemberName`, `makeRemoval`, `makeCardEntries`, `makeAlert` and `makeGroupAlert` (on a web device's handle) and
  `WebDevice.sealChats` and `openChats`. Each throws there as a call the module has no operation for, as a native instance's calls already do.
  The new export `@sylo/crypto/sylo_crypto_key_page.wasm` (and `loadKeyPageModule()` from `@sylo/crypto/node`) is the key page's module, the
  build without the feature, which has them: the same bytes the one module was before. Only apps/keys loads it. A web device's other calls
  (its rest, unlock, proofs, fills, and `openTalkWrap`, `sealTalkRest` and `openTalkRest`) stay in both. No other caller has to change: none
  of them made those calls. The Workers' module is 91.5 KiB smaller raw (33.0 KiB compressed): 1689.6 KiB and 605.8 KiB by a local build.
- **A browser's store of chats** (crypto objects spec, change `web-device-cache`, rule 199). New on `WebDevice`, in the module too:
  `sealChats({ chain, slot, plaintext, now })` seals one of the store's device-cache envelopes, authenticated, to the current `vault` epoch,
  with the web device's own id and `slot` as its context, and `openChats({ chain, slot, envelope })` opens one, authentication required. The
  core makes the context; no scope, context or device comes from the caller. It is the envelope a phone seals for its own store. A slot is 1 to
  226 characters from `!` to `~` (`malformed` otherwise). The core's version stays 7, and no caller has to change. The module grew by 3.0 KiB
  raw (0.9 KiB compressed) to 1781.2 KiB and 633.2 KiB by a local build, within its budgets of 1782 and 640 KiB.
- **A browser's chats** (crypto objects spec, change `web-talk`, rules 389 to 391). The core's version is 7. New on `WebDevice`, in the module too:
  `openTalkWrap({ rotations, n, envelope })` opens a talk wrap the backend served to a web device's `Talk`, which holds the talk secret alone and
  gives its number with `pk` and `spk` (`WebTalkKeys`, no `apk`); `sealTalkRest({ talk, rest })` and `openTalkRest({ rest, rotations, n, sealed })`
  keep that secret in the key page's storage under a `RestKey` of the new purpose `"talk"`. The module now answers, for such a handle alone, the
  calls a key page makes (the client protocol's rule 1176): `openKeySet`, `makeKeySet`, `openInvite`, `openMessage`, `sealMessage`,
  `openGroupName`, `openMemberName`, `makeRemoval`, `makeCardEntries` that bring the other person's card, `makeAlert` and `makeGroupAlert`, each
  checked against the newest card by `pk` and `spk`. A web device's handle refuses `sealAlertKeys`, `makeGroup` and an entry of its own person's
  as its caller's misuse. On a native instance alone: `Talk.sealWrap({ chain, newest, device, now })` wraps a full device's talk secret for a web
  entry of the chain's last head, under the account's newest card, and nothing while that card's `head` is past the chain (`stale_bundle`: fetch
  the chain first) or for keys newer than it (`stale_card`); `BundleChain.talkTurnOwed(card)` says whether the account's card is owed a turn
  because a browser listed at or after its `head` has left. Every card `makeTalk` and a rotation make carries `ext.head`, and `TalkCard` gives it
  as `head` (null from a native core before version 7). No caller has to change.
- **A group's alert, made once** (crypto objects spec, rule 388). On a native instance alone, on `Talk`: `makeGroupAlert({ chain, newest, chat,
  id, words, to, at })`, the body once and a part for each card of `to`, in its order, each with its account (the chats spec, rule 50). The
  words are cut until every part makes an alert of 2304 bytes with that body. `makeAlert` stays a direct chat's. No caller has to change.
- **Groups** (crypto objects spec, change `groups`, rules 384 to 388). The core's version is 6. New on `SyloCrypto`, in the module too:
  `verifyGroupLog({ chat, entries, from, first })`, a group's log, whose `ChatLog` has `group` (`ChatGroup`: the maker, the members, the open
  invites and the hash of the group's name); `checkChatKeySet` gives a group's set's `out`, `missed` and `name`; and `decodeObject` takes
  `"chat-member"`. On a native instance alone, on `Talk`: `makeGroup`, `makeMemberEntry`, `openInvite`, `openGroupName` and `openMemberName`;
  `openKeySet` takes `checks`, which the earlier secrets a group's set hands on are held to; `makeKeySet` takes `group`; `sealMessage` takes
  `mentions`; and `sealAlertKeys` takes `groups`. A group's `ChatAlert` has `group` (its name, and `own`, whether `name` is one a member gave
  themselves), and an empty `name` for a member whose own name the phone hasn't got; a direct chat's is as it was. The new codes are
  `not_allowed`, `group_full` and `wrong_name`. No caller has to change. The module grew by 29.0 KiB raw (9.8 KiB compressed) to 1682.1 KiB
  and 603.3 KiB by a local build; its budgets are 1686 and 605 KiB.
- **A chat's alert on a phone** (crypto objects spec, change `talk`, rules 374 and 382). On a native instance alone: `Talk.sealAlertKeys({ chain,
  newest, alertPk, people })`, the one way the alert secret leaves the core, sealed to the key the phone keeps for its notification code; and
  `requestAlert(sealed)` and `openAlert({ request, sealed, shared, alert, now })`, which open that item and an alert in one step and give a
  `ChatAlert`. They are for phones alone: the desktop app refuses the three to its page. The new types are `AlertPerson`, `ChatAlert` and
  `AlertRequest`. No caller has to change and the core's version stays 5. The module has
  none of it: it grew by 0.4 KiB raw (0.2 KiB compressed), a tag's name and a word in a refusal, to 1645.7 KiB and 591.2 KiB, within its budgets.
- **Chats between two people** (crypto objects spec, change `talk`, rules 374 and 377 to 383). The core's version is 5. New on `SyloCrypto`, none
  taking a key, in the module too: `directChat(a, b)` and `chatRun({ chat, before, seq, hash })`, a chat's name and its running hash;
  `verifyChatEntries({ chat, entries, from, first })`, the check of a chat's log, whose `ChatLog` a caller keeps and gives back as `from`. `first` has
  every line the caller knows of the two accounts itself (`KnownLine`: a first id, the newest statement it holds and, where the log's line ends before
  that one, the statements that lead there), each account's in the order they were its own. A line in the log with `held` null is one nobody vouched
  for: its cards are under `unvouched`, not `cards`, and nothing is sealed to them. A caller whose pin moved asks again with the log it kept and no
  entries; `checkChatKeySet(...)`; `verifyChatRemoval(...)`; and `checkChatMessage({ message, card, identity })` for a report. On a native instance
  alone: `chatCardGood(...)`, which takes the lines the caller knows today too, and in `after` the hashes up to the furthest cut of the cards that
  came later, and `Talk`, the handle `makeTalk` and `openTalk` now give as `talk`, which holds the talk secrets and every chat secret and gives none:
  `openKeySet`, `makeKeySet`, `sealMessage`, `openMessage`, `makeRemoval`, `makeCardEntries` and `makeAlert`. What signs or seals takes the account's
  chain and its newest talk card, and is refused under any other (`unknown_key`). Drop the handle when the phone locks. `beginRotation` takes `talk`,
  true for an account with a talk card: the device the rotation leaves then keeps the next talk keys with its new ARK, in what `sealVault` gives too,
  and `rotatedTalk({ chain, now })` gives their record and card once the head is stored, the same card each time it is asked, until `talkStored()`. A
  core below version 5 can't open what `sealVault` gave in between. `decodeObject` takes `"chat-keys"`, `"chat-message"`, `"chat-removal"`,
  `"chat-card"` and `"chat-alert"`, and the new codes are `wrong_chat`, `entry_broken` and `card_void`. No caller has to change. The module grew by
  43.2 KiB raw (17.1 KiB compressed) to 1653.2 KiB and 593.7 KiB by a local build; its budgets are 1657 and 596 KiB.
- **The keys of chats between two people** (crypto objects spec, change `talk`, rules 371 to 376). New on `BundleChain`:
  `verifyOwnTalkCard(card)`, the check of a talk card on its account's own chain (`wrong_account`, `invalid_key`, `old_identity`, `bad_signature`,
  `stale_card`), in the module too. On a native instance alone: `PlatformDevice.makeTalk({ chain, n, now })` draws the two secrets, seals the
  vault record that keeps them and signs their card, in one act; `openTalk(...)` gives the public keys of a record the backend served; and
  `SyloCrypto.verifyTalkCard(...)` checks a contact's card on its line, beside the one the reader holds. No call gives a secret. The new types are
  `TalkKeys` and `TalkCard`, `decodeObject` takes `"talk-card"`, and the new codes are `card_conflict` and `held_broken`, the second for a held
  card that has itself gone bad. `sealVaultItem` refuses the kind `talk`, the general calls that take a scope refuse the epoch name `talk-box`,
  and `beginRotation` throws for a drop of it; no caller names either today, so none has to change. The core's version stays 4. The module grew by
  5.8 KiB raw (1.5 KiB compressed) to 1610.0 KiB and 576.6 KiB by a local build; its budgets were 1613 and 579 KiB.
- **A package part's header is refused as the reader that opens the part refuses it** (crypto objects spec, rule 282). `decodePackagePartHeader`
  gives the first problem in byte order for a header that reaches past 4096 bytes, `malformed` for a value that is no map before it is
  `non_canonical`, and `invalid_object` for a context that is no part's or an `ext` of no valid form, where it gave `too_large`, `non_canonical`,
  `wrong_context` and nothing. Every part a sealer made is taken as before. No caller has to change.
- **A package part's header checked with no key** (crypto objects spec, rule 282; backend API spec, rule 162). New on `SyloCrypto`:
  `decodePackagePartHeader({ prefix, length, account, package, part })`, for a store of packages: from a part's first 4096 bytes (all of a
  shorter one) and its whole length it gives the key id its content key is wrapped to and its header's length, or refuses with rule 48's
  codes for the type `backup`, then `wrong_context` unless its context is exactly the named part's. It answers on an instance with a server
  too. The backend read the header's end and members in TypeScript before; its answers are the same. No other caller has to change. The
  module grew by 2.6 KiB raw and 0.9 KiB gzipped, to 1604.2 KiB raw by a local build; its raw budget is now 1608 KiB, the gzip one still 575.
- **An opened peer item comes with the signed item too** (crypto objects spec, change `peer-item-opened`, rule 353). `openPeerItem` gives `item`
  beside `body`: the bytes its sender signed, which hold the words, for the receiver's own sealed record. No caller has to change.
- **A sealed peer item comes with the signed item inside it** (crypto objects spec, change `peer-item-kept`, rule 352). `sealPeerItem` gives
  `item` beside `envelope`: the signed item's bytes, which hold the words, for the sender's own sealed record. The same item sealed again under the
  same epoch of the sender's gives the same `item`; under another epoch it is signed anew. No caller has to change, and there is no call that
  seals bytes signed before.
- **The items with words** (people spec 1.8, rule 64). New on `SyloCrypto`, none taking a key: `writeItemBody({ kind, members })` gives the
  `body` of a `request`, an `ask`, an `answer` or a `withdraw` for `sealPeerItem`, and `readItemBody({ kind, body })` gives back `kind` and
  `members` of one `openPeerItem` opened (`unknown_item_kind`, `too_large` on writing, `malformed_item_body`). `itemText(text)` makes a
  typed text ready first, its line endings, tabs and Normalization Form C; it refuses nothing. The types are `ItemBody` and `ItemMembers`.
  Every text a call returns now keeps a leading U+FEFF, which the package used to drop as a byte order mark; no caller has to change.
  The module grew by 41.5 KiB raw (19.1 KiB compressed) to 1596.0 KiB and 572.3 KiB, most of it the NFC tables;
  its budgets are 1600 and 575 KiB.
- **The test build makes a line statement** (crypto objects spec, change `line-statement-test-build`, rule 357). `firstLineMembers` and
  `signLineStatement` now answer on the test build too, so a dev account, whose chain has no trusted signer, signs its first statement with
  its identity key where a tool stands in for a phone (the terminal client's People harness on staging). The release module is unchanged
  and still leaves both out, with every other call that makes a line, a card or a rotation; the package refuses the test build for
  `production`, and a production verifier refuses a chain listing a dev device. No caller changes. Both calls now have a TypeScript test
  on the test build (`test/shared/boundary.ts`).
- **A person's own server** (crypto objects spec, change `server`, rules 363 to 369). The core's version is 4. `InstanceOptions` gained
  `server`, the 32-byte key id of the server an install pinned (or a person's server's own, on its edge and backend), fixed for the instance's
  life, and `activations: "proven"`, which says the bundle has the connection proofs' wiring; `instance.server` reads the first back. An
  instance with a server opens only chains of that server (`wrong_server`), writes `!server` into every head its devices sign, writes the
  joiner's server into every pairing offer and refuses an offer of another server at the approver (`wrong_server`), keeps its devices' records
  bound to it and reopens no other's (`wrong_server`), seals intent keys only for its own account (`wrong_account`), and makes no home
  operation (a call to one throws). New on `SyloCrypto`: `normaliseOrigin(address)`, `serverFingerprint(identity)`, `serverChallenge(origin)`
  and `verifyServerProof({ challenge, proof })` (which spends the challenge and says whether the instance is now `marked`; a refusal is a
  `ServerProofRefusal`, which carries the new key's `fingerprint` beside `server_changed` and, on a pinned instance, the `origin` the pinned
  key's proof for this nonce names beside `wrong_origin`, both made in the core), `"server-proof"` for `decodeObject`,
  `serverConnection({ origin, account })`, `createServerKey()` and `importServerKey(secret)`; new classes `ServerChallenge`,
  `ServerConnection` (`verify({ proof, activationKey })` gives a `ProvenActivation`, which goes when the connection is dropped; its
  proofs move forward, so one naming an activation it proved before its latest is `superseded_activation`, as is a `ProvenActivation` it
  gave for an activation it has since moved past, and after 256 activations a new one is `too_large`, for the app to open a new
  connection),
  `ProvenActivation` and `ServerKey` (`public()`, `prove(members)`). On a marked instance (rule 369) every seal to an activation and every
  object naming one takes a `ProvenActivation`: `sealIntentKeys({ proven, intent })` in place of `activationKey`, `prepare(..., { proven })`
  and a dev device's `sign(..., { proven })` for an intent naming an activation, a lock opening, a connection proof or a host proof,
  `lockOpenMembers({ proven })` and `lockReleaseSeal({ proven })`; bytes are `unproven_activation`. A device the core marks names and seals
  to no activation until its record is sealed again (`sealVault`, or a dev device's `export()`): until then those calls are
  `record_unsealed`, so seal the record right after `verifyServerProof` answers `marked: true`, and after making, recovering, joining or
  rotating a device on a marked instance. A phone's instance refuses `createServerKey` and `importServerKey`. New
  codes: `wrong_use`, `server_changed`, `server_moved`, `wrong_server`, `unproven_activation`, `record_unsealed`, `superseded_activation`. **What changes for callers that pass:** nothing
  for an instance made without `server`: every existing call answers as before, and `sealIntentKeys`, `prepare`, `sign`, `lockOpenMembers`
  and `lockReleaseSeal` take the same arguments they took. The module grew by about 61.3 KiB raw (22.9 KiB compressed) to 1548.4 KiB and
  551.4 KiB; its budgets are 1552 and 554 KiB.
- **A signed peer item checked with no key** (crypto objects spec, change `peers`, rule 359). New on `SyloCrypto`:
  `checkPeerItem({ item, card })`, for a caller that holds no secret of either account, the backend with a report's evidence: `item`
  is the signed item as its receiver opened it or its sender made it, and `card` one card the caller verified itself when it stored
  it. Rule 48's codes for the card, then for the item; `wrong_account` for a card that isn't the account's the item is `from`;
  `unknown_key` for an item of an epoch above the card's and `stale_sender_key` for one below it; then `bad_signature`. It gives
  `from`, `to`, `id`, `kind`, `at`, `exp` and `epoch`, and no body. It checks nothing of the card's own signature and none of what
  `openPeerItem` checks (no floor, no grace, no `exp`), so a pass says only that the key the card names signed that item. **What
  changes for callers that pass:** nothing: no existing call answers differently, no code is new, and the core's version stays 3.
- **Peers: the card, the line, the contact pin and the item** (crypto objects spec, change `peers`, rules 344 to 358). The core's version
  is 3. **What changes for callers that pass:** `peers` is a scope, which only a sub-intent names: a session, routine, task, renewal
  or web intent that names it is `invalid_object`, and a sub-intent a web entry's key signed `scope_not_granted`; nothing else an
  existing caller sends changes. The general calls of a device and of an activation (seal, open, open a recording part, wrap again, hold for
  a waiting key) throw for the scope `peers`, as they do for `logins`; a home's release carries no `peers` secret (`scope_not_granted`); and a dev device's `sign` throws for a line statement, a card and an item. New codes: `stale_sender_key`, `item_mismatch`, `contact_mismatch`, `stale_card`, `stale_pin`, `stale_line`,
  `line_broken`, `line_mismatch`, and new uses of `old_identity` and `rotated_epoch`. `ObjectType` gained `"peer-card"`, `"peer-item"`,
  `"contact-pin"` and `"peer-line"`; `DeviceSigned` gained `"contact-pin"`, which any key of a full device signs, and `"peer-line"`, which
  only a `biometric` key signs and which names no `by`: the device's key goes in as `key` (`key_mismatch` for members naming another).
  - **What the backend and your Sylo's object check, with no key.** New on `BundleChain`: `verifyOwnCard(card)`, a card against its own
    chain (rule 347); `verifyOwnLine({ held, statements, now })`, a line against its own chain (rule 358), `held` being the whole line already
    held and `replaced` saying a new first statement took its place; `lineState()`, what the chain says for its line after its last head
    and the `seq` of the head that last moved it, so a head needs a line statement exactly when that `seq` is its own (the backend's
    `line_missing`); and `verifyContactPin({ pin, held? })` (rule 349), whose `role` is a `KeyRole`. A whole line is checked again by giving it as `held`
    with no `statements`: a first statement among `statements` is taken alone, and starts a held line over only when its `at` is after
    the held one's (`stale_line`). `now` is always given: a caller that stores the line passes its clock, and a first statement signed more
    than two minutes ahead of it is `not_yet_valid`; a device or a Sylo that only reads its own line passes `null`. New on `SyloCrypto`: `verifyPerson({ contact, first, line, card?, pin, handoffs? })` (rule 350), where
    `first` and `pin` are always given, each a value or null, and `line` holds at most 256 statements (`too_large`). A handoff is
    followed only with `handoffs: true`, which a full device alone passes. Its result is a union on `moved`. Without `handoffs` the core
    stops before a handoff that passes and gives `{ moved: true, n, line }` and nothing else, so a Sylo can't read an identity or a card
    without branching; otherwise `{ moved: false, ... }` holds where the walk ended and the `card`. A line longer than 256 is walked in
    pages: feed what one page gives back as `pin` (its `epoch` your own pin's while `rotations` is that pin's, 0 otherwise), ask the backend
    from that number, and pass the card with the last page only.
  - **What your Sylo's object does with a `peers` secret.** New on `Activation`: `sealPeerItem({ chain, own, card, to, id, kind, at, exp,
    body, now })`, which signs as the chain's account with the secret of the epoch of `own`, the account's own newest card, checked here
    against the chain and against the secret (`scope_not_granted` with no live secret of that epoch, `key_mismatch` for a card whose `spk`
    the secret doesn't give), and seals to `card`, the receiver's, whose `account` must be `to` (`wrong_account`); and `openPeerItem({
    chain, envelope, from, newest, earlier?, floor, stored, now })` (rule 353), which checks the cards before it looks at the envelope. No call gives a `peers` secret or a peer signing key.
  - **What only a full device makes: a native instance's alone,** as a rotation is, so the module leaves the calls out. On
    `PlatformDevice`: `peerCard({ chain, epoch, at })`; `signHeadOnLine({ chain, members, line, at })`, a head that changes the trusted set,
    signed and held back behind a `LineAct` (kind `line_act`) until its `set` statement is, and `signChangeHeadOnLine({ chain, statement,
    entry?, homing?, line, at })`, the same for the head a device-change statement asks for (a pairing a trusted `biometric` key
    approved); both give the act, the statement's `members`, its one `signer` (the head's own trusted signer) and, when that is this
    device's `biometric` key, what it signs. `line` is the account's whole served line, an array from its statement 0, which the core
    checks against the chain before it signs anything. `beginRotation` takes the same `line`, and then `finishRotation` gives the `handoff` and the new `card` with the head (both null with no line), or refuses
    `statement_missing` where the handoff waits for the `biometric` key's second signature: `holdRotation` then gives what that key signs,
    and `finishHandoff` the rotation. On `SyloCrypto`: `firstLineMembers({ chain, at, replaces? })` (`replaces` being statement 0 of a line it starts over, which it is then timed after), `signLineStatement({ members, words? |
    identity? })` and `finishLineAct({ act, statement? | words? })`, which throws for both or neither and takes only the act's own
    signer's statement (`unknown_key`). A head made through `signHeadOnLine`, `signChangeHeadOnLine` or a rotation begun with `line`
    leaves the core only with its statement. The plain `signHead` and `signChangeHead`, and a rotation begun without `line`, still give
    a bare head: the core doesn't know whether the account has a line, so a device that skips the line calls is stopped by the backend
    alone (`line_missing`). These wrappers have no TypeScript test, for the reason the rotation's don't: the calls are tested through a
    native instance in `crypto/mobile/tests/device.rs`.
  - The module grew by 49.0 KiB raw and 21.9 KiB gzipped, to 1471.6 KiB and 521.5 KiB by a local build, and by 0.5 KiB more with the
    check of each head's own signer (rule 358), to 1472.1 KiB and 521.7 KiB; its budgets are 1475 and 525 KiB.

- **Rotating the root key** (crypto objects spec, change `rotate`, rules 330 to 343). Every chain is now checked with rule 65's steps 12
  to 14, and the core's version is 2. **What changes for callers that pass:** `BundleChain.last().identity` is the chain's current
  identity, which a rotation head replaces; `verifyCancel` takes a pin reset's cancel only from a trusted signer on a chain that has one
  (a `biometric` key its genesis lists is one), `wrong_key_role` for the identity key or a `passcode` key there, and answers `role:
  "recovery"` for the recovery signing key and `device: null` for a trusted key the last head no longer lists; `currentEpoch` never gives
  an epoch older than its scope's rotation epoch; `openIntentKeys` refuses such an epoch's secret (`rotated_epoch`) and `redeemDeposit`
  leaves it out. New codes: `statement_missing`, `old_identity`, `rotated_epoch`. `ObjectType` and `DeviceSigned` gained `"trust"` and
  `"rotate"`, a statement's members being `head` and `at`, which only a `biometric` key signs (`wrong_key_role` before the platform is
  asked). New on `BundleChain`: `state()`, what a verifier keeps with its pin (`identity`, `recovery`, `trusted`, `rotations`, `floors`
  and each head's `kinds`), and `replaceFork({ kept, rotations })`, whether an object pinned on `kept` (null after a pin reset) takes this
  chain, the backend's (`bundle_fork`, `stale_bundle`, `wrong_account`). New on `SyloCrypto`: `headDigest(head)`, the digest a statement
  names; and, in a native instance alone, `membersDigest(members)`, the same of a head about to be signed, `recoveryKey(words)`, the words'
  signing key, public half and key id, and `recoveryStatement({ words, digest, at, rotate? })`. New on `PlatformDevice`: `beginRotation({ chain, now, authority, words?, wrap?, newWords?, dropScopes?, dropEpochs? })`,
  which makes the new ARK in the core and keeps it behind a `Rotation` (kind `rotation`), and `finishRotation({ rotation, chain,
  statement? })`, which gives the rotation head, its wrap, new words when it made them and the device as the head lists it; a native
  instance's alone, as a rotation is made on the device it keeps, so the module leaves the two calls out. A device reads what was sealed
  before a rotation through the rotation head's links, with no call of its own. The TypeScript wrappers of the five native calls have no TypeScript test: this
  package's tests run the module, which leaves them out, and the calls themselves are tested through a native instance in
  `crypto/mobile/tests/device.rs`. The module grew by 23.5 KiB raw and 9.6 KiB gzipped, to
  1422.6 KiB and 499.7 KiB by a local build; its budgets are 1425 and 506 KiB.
- **An invite's keys and join proof** (people spec 1.0, rules 25 to 29). New on `SyloCrypto`, none keeping a key:
  `inviteKeys({ secret, inviter, invite })`, an invite's lookup key, which a redeemer sends the backend, and its `lookup`, the hash the
  inviter posts, both bound to the inviter's account id; `joinProof({ secret, inviter, invite, redeemer })`, the 32-byte proof a redeemer
  gives the inviter; and `checkJoinProof({ ..., proof })`, the inviter's check in constant time (`bad_join_proof`). Each refuses a secret,
  account id or invite id of the wrong size as `malformed_invite`, `checkJoinProof` before it looks at the proof. The MAC key never leaves
  the core: no call gives it. Nothing changes for other callers.
- **A package's file list of any size** (crypto objects spec 1.66, rule 298). `packageFileList`, `readPackageFileList` and
  `Activation.beginPackage({ files })` take the same inputs and give the same results, but no longer carry a list in one call, whose
  arguments the default `maxCallBytes` (2 MiB) bounds: a package of more than about 45,000 files could be neither listed, stored nor opened.
  They give the files to the core in pages, and the list in pieces, each within half `maxCallBytes`, to a maker or a reader held behind a
  handle (kind `file_list`, new calls `package.file_list_writer`, `file_list_write.add` and `.end`, `package.file_list_reader`,
  `file_list_read.piece` and `.end`; `activation.begin_package` takes the reader as `list`, and consumes it). The reader refuses with
  exactly the code the whole list gives, and the maker gives the same bytes; the whole-list calls (`package.file_list`,
  `package.read_file_list`) go through them too. Callers change nothing. The module grew by 7.9 KiB raw and 2.2 KiB gzipped to 1279.2 KiB
  and 458.1 KiB; its budgets are 1283 and 459 KiB.

- **A mailbox item's intent names its item** (crypto objects spec 1.47, rule 289). New on `SyloCrypto`: `itemBinding({ item, id })`, the
  `!item` a device puts in the `ext` of the one-turn intent it signs beside a mailbox item (`hash`, the SHA-256 of the item's envelope, and
  `id`, its client message id; `invalid_object` for an id out of bounds). New on `BundleChain`: `verifyMailboxItem({ intent, item, id, now })`,
  the home runtime's check before it opens anything for an item (rule 70's steps 1 to 7, then `wrong_item`, then `expired` 7 days past the
  intent's `exp`), giving the intent's `id`, `device`, `role` and `exp`. An intent decodes with `!item` only on a one-turn intent. The module
  grew to 1147.4 KiB and 413.6 KiB gzipped; its budgets are 1148 and 414 KiB.

- **A package's manifest from its parts' sums.** `Activation.signManifest({ ... })` takes each of `parts` as `{ size, hash }`
  (`PackagePartSum`), the part's length and SHA-256, where it took the parts' bytes: an exporter that sends a package part by part keeps
  only those of the parts it already sent. A caller holding bytes passes each part's length and SHA-256. The signed manifest is the same.
  No spec change. The module grew by 464 bytes raw and 228 gzipped to 1143.5 KiB and 412.2 KiB (gzipped as the budget test does); the
  gzipped budget is 413 KiB.

- **A package opens part by part** (crypto objects spec 1.43, rule 288). `Activation.openPackage({ chain, manifest, expected, parts, files?,
  now })`, which took every part in one call, is gone: a package past the call limit couldn't be opened, and one under it took its instance to
  four times its size, which it kept. New on `Activation`: `beginPackage({ chain, manifest, expected, files? })` checks the manifest and the
  file list once and gives `opening`, a `PackageOpening` held in the instance, with `package`, `seq`, `storage`, `parts` and `files`. Its
  `part({ chain, part, bytes, now })` takes the parts in order, each in pieces cut anywhere, and gives the data of the segments a piece
  completes and `done` at the part's last byte (`out_of_order`, `wrong_package`, rule 236's codes, `too_large`); `finish()` ends it
  (`wrong_package`, `truncated`). Any refusal ends the opening, and every later call gives the same code; `drop()` wipes the part's key. A
  30,000-message package (one part of over 8 MiB) now leaves the importing instance at 12.9 MiB, where the one call left it at 106.9 MiB.
  The module grew by about 4.9 KiB raw (1.1 KiB compressed) to 1142.3 KiB and 411.5 KiB; its budgets are 1143 and 412 KiB.

- **A web device's unlock statement and resume proof** (crypto objects spec, rules 295 and 296), for the key page and the edge. New on `SyloCrypto`:
  `prepareWebUnlock({ account, device, by, key, at })`, the statement's body and the challenge its passkey is asked to assert over;
  `finishWebUnlock({ body, sig, ad, cd })`, the statement from the passkey's assertion; `prepareWebResume({ account, unlock, aud, challenge })`,
  a resume proof's body and the message the in-memory unlock key signs; and `finishWebResume({ body, key, signature })`, the proof. On a
  `BundleChain`, `verifyWebUnlock({ statement, resume, proved, activation, challenge, now })` returns `{ device, id, at, until, be, bs }` or
  refuses with the first code that applies (`wrong_account`, `unknown_key`, `wrong_key_role`, `wrong_device`, `bad_signature`, `wrong_origin`,
  `not_verified`, `expired`, `wrong_audience`, `wrong_challenge`). `decodeObject` takes `"web-unlock"` and `"web-resume"`. A passkey's check counts
  for a saved login and approves a card's payment.

- **A web device's secrets at rest** (crypto objects spec 1.27, rule 252), for the key page. New on `SyloCrypto`: `webPrfSalt(purpose)`, the
  salt its passkey's PRF is evaluated over (`"unlock"` or `"vault"`), and `restKey({ prf, id, purpose })`, a `RestKey` held in the instance
  whose `seal(plaintext)` and `open(sealed)` keep the device's secrets in the key page's storage (`invalid_key`, `malformed`, `too_large`,
  `open_failed`). `open` is for what the key page itself sealed: it refuses the recipient and the scope secrets `WebDevice.sealRest` made, which carry a separate associated-data domain (crypto objects 1.64). Nothing else changes. The module grew by about 5.2 KiB raw (1.7 KiB compressed) to 1114.4 KiB and 402.4 KiB; its budgets
  are 1115 and 403 KiB.

- **A web device's operations** (crypto objects rules 47, 51, 252, 256 and 258), for the key page; no new spec rule, no new minor. On the
  `WebDevice` a pairing's `openTransfer` gives: `sealRest({ unlock, vault })`, its recipient secret and every scope epoch's secret sealed for the
  page's storage (the `vault` scope's under the `vault` key, the rest under `unlock`; each seal names its scope and epoch); `openScopeWrap({ chain,
  scope, epoch, envelope })` (`key_mismatch` for a wrap the identity-signed head doesn't vouch for); `epochs()`; `openLoginLabels` and
  `openOtpLabels` (labels and allowance, never a password or a seed's secret); and `sealLoginFill` and `sealOtpFill`, which open the record and seal
  the fill inside the core as the phone's `device.sealLoginFill` does. On `SyloCrypto`: `openRest({ id, account, unlock, vault, recipient, scopes
  })`, `prepareWebRequestProof` and `prepareWebConnectionProof` with `finishWebProof` (the background key's WebCrypto signs the message), and
  `prepareRetire` and `finishRetire`, which bind the chain-less `cancel.retire_*` operations. No call returns a scope secret, the recipient secret,
  a PRF output or a vault plaintext. The module grew by about 22.4 KiB raw and 6.1 KiB gzipped; its budgets are 1275 and 456 KiB.

- **Your Sylo on a computer** (crypto objects spec 1.30, rules 265 to 284). `ObjectType` and `DeviceSigned` gained `"home"`,
  `"home-ticket"`, `"tunnel-proof"`, `"channel-proof"`, `"home-move"`, `"home-receipt"` and `"home-manifest"`; a device signs tickets,
  tunnel proofs, home receipts and manifests with its background key alone, and home and move statements with a presence key. New on
  `BundleChain`: `home()`, the device the last head names or null; `verifyHomeTicket({ ticket, now, last })` (`not_home`, `old_ticket`
  against the newest ticket taken, null for none); `verifyTunnelProof({ proof, challenge, ticket, now, last })`;
  `verifyChannelProof({ proof, hash, now, intent?, cancelled })`, a device's or a browser's under its grant; `verifyHomeMove({ move, now,
  taken, current })` (`already_home`, `already_used`); `verifyHomeReceipt({ receipt, intent, activation })` and `verifyHomeReceipts({
  receipt, previous })`; `checkHomeManifest({ manifest, activation?, purpose?, move? })`, a manifest's signature and purpose with no key and
  no part (rule 283's steps 1 to 6), what a relay checks, which adds about 2.5 KiB raw (0.8 KiB compressed): budgets 1117 and 404 KiB; and `beginPackagePart({ package, part, now })`, a part's `BackupSealer`, sealed with no secret to `core` and at
  most 32 MiB. `verifyIntent` takes `used`, the one-turn intents a home runtime used (`already_used`). New on `SyloCrypto`:
  `initiateHomeChannel({ account, ticket, key })`, a `HomeInitiator` whose `finish(message)` gives a `HomeChannel` (`hash`, `seal`,
  `open`; any refusal ends it and wipes its keys). New on `Activation`: `channelKey()`, `respondChannel({ account, ticket, message })`,
  `openHomeRelease({ chain, receipt, intent, parent?, release })`, `openPackage({ chain, manifest, expected, parts, now })` (from 1.43 `beginPackage`),
  `signManifest({ ... })` for a move to a computer, and `openIntentKeys` takes `used`. New on `DevDevice` and `PlatformDevice`:
  `signHomeHead({ chain, statement, home, at })`, `homeReleaseScopes({ chain, intent })` and `sealHomeRelease({ chain, activationKey,
  receipt, scopes })`, the keeper's release from the ARK. New codes: `home_mismatch`, `not_home`, `already_home`, `old_ticket`,
  `wrong_package`, `already_used`. Nothing else changes. The module grew by about 70.5 KiB raw (23.3 KiB compressed) to 1109.1 KiB and
  400.7 KiB; its budgets are 1110 and 401 KiB.

- **A Remote grant** (crypto objects spec 1.73, rules 308 and 309). `ObjectType` and `DeviceSigned` gained `"remote-grant"`: members `account`,
  `bundle`, `on`, `seq` and `nbf`. New on `PlatformDevice`: `signRemoteGrantPresence({ role, account, bundle, on, seq, nbf })` (a `biometric` or
  `passcode` key, `on` or off), `signRemoteGrantBackground({ account, bundle, on, seq, nbf })` (the background key, `wrong_key_role` for `on:
  true`) and `finishRemoteGrant({ role, body, signature })`. New on `SyloCrypto`: `decodeRemoteGrant(grant)`, which reads `id`, `account`,
  `bundle`, `on`, `seq`, `nbf` and the `signer`'s key id and checks no signature. New on `BundleChain`: `verifyRemoteGrant({ grant, account,
  lastSeq, now })` for the computer, with the chain it verified itself, the account it is linked to and the `seq` of the newest grant it took
  (0 for none); a signer a later head removed still passes (`unknown_key` only when the grant's own `bundle` had dropped it).
- **A host's proof, and approvals signed on the device that acts** (crypto objects spec 1.24, rules 238 to 243). `ObjectType` and
  `DeviceSigned` gained `"host-proof"`, which a device signs with `sign` or `prepare` and `finish` with its background key alone (a presence
  key is `wrong_key_role` before the platform is asked); its members are `account`, `bundle`, `host`, `aud` and `at`. New on `BundleChain`,
  for your Sylo: `verifyHostProof({ proof, host, activation, now, last, device })`, with `last` and `device` what it kept of the host's
  earlier proofs, null for a host it never took one from (`wrong_host`, `wrong_device`, `expired` for a proof no later than `last`); and
  `verifyHostApproval({ approval, action, kind, host, device, run, now, used, since })`, an approval of an action through a host (its
  `ext["!host-op"]`) marked `ext["!acting"]` with the host's id, signed on the device the host's proof named, of one use. `verifyApproval`,
  `verifyCallApproval` and `verifyCardApproval` refuse an approval marked `!acting` (`wrong_action`). Nothing else changes. The module grew
  by 5.3 KiB raw (2.3 KiB compressed) to 1021.6 KiB and 366.9 KiB; its raw budget is 1022 KiB.

- **The box's backups and the `workspace` scope** (crypto objects spec 1.23, rules 231 to 236). New on `SyloCrypto`, for the box:
  `beginBackup({ kem, pk })`, a backup of the home folder sealed to the `workspace` epoch's public key with no secret, behind a
  `BackupSealer` whose `seal(data)` seals the next segment (1 to 1048576 bytes) and `finish(data)` the last (0 to 1048576), marked, wiping
  the content key; and `createRestoreKey()`, the box's one-time key for one restore, a `RestoreKey` (`kem`, `pk`, `kid`) whose
  `openBackup({ header })` opens the header your Sylo wrapped again for it and gives a `BackupOpener`: `push(data)` takes the backup's bytes
  cut anywhere and gives each segment's bytes as it opens (`data`, `segments`, `ended`), and `finish()` says whether they were the whole
  backup (`truncated`, `wrong_backup`, `out_of_order`, new codes among them). New on `Activation`: `rewrapBackup({ chain, header, backup, to,
  now })`, one backup's content key wrapped again to a restore key under a live `workspace` intent, for the id your Sylo's own record names.
  Intents may name `workspace` (a sub-intent, a routine or a task). Nothing else changes. The module grew by 19.8 KiB raw (6.8 KiB compressed)
  to 1016.2 KiB and 368.4 KiB; its budgets are 1017 and 371 KiB.

- **Phone calls** (crypto objects spec 1.7, rules 162 to 173, landed after 1.12). New on `BundleChain`, for your Sylo's handler and gate:
  `verifyCallApproval({ approval, action, call, run, now, used, since })`, a call's approval, of one use (`wrong_action` for more);
  `verifyVoiceConsent({ consent, take, passage, now })` (`wrong_take`); `verifyEnvelope({ envelope, now })`, a Transcendence envelope and
  its call part; and `coversCall({ envelope, action, now, used })`, whether it covers a call, `why` (`own`, `share`, `minutes`, `per_day`)
  when it doesn't. New on `SyloCrypto`: `consentMembers(...)` and `envelopeMembers(...)`, what a device signs as `"voice-consent"` or
  `"transcendence"` with `sign` or `prepare` (both refuse a background key's, a platform device before its platform is asked), with the
  hashes and the call part's defaults (3, 10, false, false) the core fixes; and `beginRecordingPart({ kem, pk, call })`, a part of a call's
  recording behind a `RecordingPart`, whose `seal(audio)` seals the next segment and whose `drop()` wipes its key. New on both device kinds:
  `openRecordingPart({ chain, scope, call, part })` (`wrong_part`, `out_of_order`). `ObjectType` and `DeviceSigned` gained
  `"voice-consent"` and `"transcendence"`. Nothing else changes. The module grew by about 30 KiB raw (10 KiB compressed) to 899 KiB
  and 323 KiB; its budgets are 912 and 328 KiB.
- **The Locked folder** (crypto objects spec 1.71, rules 303 to 307). New keyless calls on `SyloCrypto`, none of which keeps a key: `lockMake`,
  `lockPublic`, `lockItemKey`, `lockItemWrap`, `lockItemUnwrap`, `lockSeal`, `lockOpen` (a locked item's seal, a header of its own, so an app seal never
  opens as it), `lockItemsDigest`, `lockOpenMembers` and `lockPutMembers` (the members of the two statements a device signs with a presence key,
  which `device.prepare` and `device.finish` now take as the types `lock-open` and `lock-put`), `lockReleaseSeal`, `lockPasswordSalt`, `lockPasswordHash`
  (Argon2id, 64 MiB, 3 passes: the password comes already in normalization form C), `lockPasswordWrap` and `lockPasswordUnwrap`; on a chain,
  `verifyLockPut` and `verifyLockOpen`; on an activation, `openLockReleases`. A vault item of the kind `lock` seals and opens through
  `sealVaultItem` and `openVaultItem` as a login does; its labels never hold the secret. Nothing else changes.
- **An app's seal** (crypto objects spec 1.69, rule 302). New: `SyloCrypto.appSeal({ fk, app, kid, ctx, plaintext })` and
  `SyloCrypto.appOpen({ fk, app, kid, ctx, sealed })`, the inner layer a host puts under an app's folder key inside the ordinary envelope (`ctx` is
  that envelope's context). `appSeal` draws the seal's `r` from the module's own randomness, so no call can pass one; `appOpen` checks the whole
  header before it decrypts (`too_large`, `malformed`, `non_canonical`, `unsupported_version`, `wrong_type`, `invalid_object`), then `wrong_item` for
  another app, `key_mismatch` for another key id and `open_failed` for a payload, `r` or context that is not the one the seal was made with. Both
  are keyless calls (no handle): the folder key is an argument and never leaves the host that calls them. Nothing else changes. The module grew by
  about 4.8 KiB raw (1.9 KiB compressed) to 1303.4 KiB and 465.8 KiB; its budgets are 1305 and 467 KiB.
- **A login's pod copy** (crypto objects spec 1.68, rules 299 to 301). New: `sealPodLogin({ chain, id, version, seen, envelope, neverFill, at })`
  on both device kinds, which opens a login's record in the core, refuses one whose `ext.fills` isn't `own` (`not_own`), and gives
  `{ sealed, domains }`: the login's copy sealed to the current `logins` epoch, and the registrable domains the Durable Object files it under; and
  `Activation.sealPodFill({ chain, item, version, sealed, key, run, fill, origin, top, expires, now })`, which opens a stored copy with the
  `logins` secret a live intent gave and gives the fill sealed to the fill key (`wrong_recipient` without that secret, `never_fill`,
  `wrong_origin`, `expired`, and the fill key's codes). `open`, `seal`, `sealWaiting` and `rewrap` refuse the scope `logins` (`internal`), so
  `sealPodFill` is the only call that reads a copy. `loginMatch` no longer needs the login's `allow`: a same-port origin of its domain is `site`
  (rule 181), and `allowOrigin` with scope `site` refuses a sibling on another port.
- **A login your Sylo makes** (crypto objects change `pod-made-logins`, rules 360 to 362). New: `Activation.makePodLogin({ chain, key, run, fill, origin, top, expires, now, username? })`,
  which, with the `logins` secret of the current epoch a live intent gave, checks the request as `sealPodFill` does (and `wrong_origin` for a top-level page of another login site than the frame),
  draws a password in the core, and gives `{ item, domains, copy, sealed }`: the copy sealed to `logins` at version 1, its id and the domains it is filed under, and the fill sealed to the fill key
  (`wrong_recipient` when the current epoch's secret isn't held, `no_current_epoch`, `expired`, `invalid_object` for a `username` that isn't a vault item's text, and the fill key's codes); and
  `adoptPodLogin({ chain, item, version, sealed, now })` on both device kinds, which opens such a copy with the `logins` secret its own keys give and gives the Vault login's record, `{ envelope }`
  (`not_made` for a copy a device made, `wrong_account`, `wrong_item`). Neither result has a member that can hold the password. Its vectors are the spec `crypto-objects-made`. The module grew by about 11.6 KiB raw to 1486.5 KiB and 528.4 KiB compressed; its budgets are 1492 and 531 KiB.
- **A login's labels with its allowance** (crypto objects spec 1.12, rule 195). `openVaultLabels` on both device kinds now gives a login's
  `allow` too (`"site"` or null), so a device can ask `loginMatch` what a login's allowance takes in without opening the login whole; it
  runs the core's `open_login_labels`, and a caller that builds `VaultLabels` itself adds the member. Nothing else changes.
- **Importing logins** (crypto objects spec 1.11, rules 190 to 194). New on both device kinds: `importLogins({ chain, file, held,
  neverFill, now })`, another password manager's CSV export read in the core, each login and authenticator key sealed as a vault record of
  a new id, giving `records` (`kind`, `id`, `envelope`) and `counts` alone (`too_large`, `invalid_object`). `file` is `{ bytes }`, within
  `maxCallBytes`, or on a phone `{ path }`, which the native instance reads itself; here a path throws. `NativeInstance` gained
  `importLogins(path, request)`. The module grew by about 34 KB raw: 869 KiB raw and 312 KiB compressed, its budgets 880 and 316 KiB.
- **An import gives a held login its missing password** (crypto objects spec 1.55, rules 192 to 194). `importLogins`' `held` entries are
  `{ origin, username, hasPassword, record }`, `record` the login's record as the backend served it (`id`, `version`, `seen`, `envelope`), which the
  core opens to compare a row with the login by value (null only for a login with a password whose record the caller lacks, which no row then
  duplicates); one with no password must bring it. A row with a password for such a login gives it that password as its next version: `records`
  carry a `version` (1 for a new record), and `counts` gain `restored`, `no_password` and `codes_skipped` (a restored row's key, counted and
  not added); from 1.57 also `fields`, `second_password`, `second_note` (a login made beside a stored one with the same password and another note) and
  `held_unreadable`; from 1.58 also `merged` (a row that added to a login an earlier row made) and `rows`, so that `logins`, `restored`, `duplicate`,
  `merged`, `other`, `not_website`, `unreadable` and `never_fill` add up to `rows`. A held login whose record does not open, is not the account its `held` entry names (its `origin` among the record's own origins,
  its `username`), or holds a password its entry does not say, is left out, counted `held_unreadable`, and never written to; the import goes on. A row whose file holds a password the core did not take is `unreadable`, never a login without it.
- **A vault of any size reaches an import** (crypto objects spec 1.59, rule 194). `importLogins` no longer carries every login of the vault in one
  call, whose arguments the default `maxCallBytes` (2 MiB) bounds: a vault of about 3,300 logins refused every import, whatever the file held. It
  holds `held` in the instance a few at a time (`holdLogins({ chain, held, now, into? })` on both device kinds, `import_hold`, each call within half
  `maxCallBytes`), which opens each record and keeps what it holds behind a handle (`HeldLogins`), and imports naming that handle (`held` may be a
  `HeldLogins` too). The count `repeated` is a row that repeats a login an earlier row of the file made and adds nothing, and `duplicate` only a
  login the vault held before the import.
- **One facility holds every many-record operation's records** (crypto objects spec 1.60, rule 194). An operation on more records than one call
  carries takes them into the instance a few at a time, as **held records** behind a handle, and names the handle: `importLogins` does with the
  vault's logins, and `verifyHandoff` with a restore's records and blobs (each held as its address and its envelope's digest, so a restore of any
  size is checked: before 1.60 about 2,000 records of 1 KiB crossed the 2 MiB cap), which it holds in as many calls as the records take (`handoff.hold`,
  each within half `maxCallBytes`) and checks, whatever the number. A held set is **consumed** by the operation that names it, whatever the
  operation gives, so it is wiped at once and no retry compares with it again (1.59's `importLogins` left it for a retry; a `HeldLogins` is gone
  after an import and naming it again throws); it is **bound** to its operation, its device and the account's chain (a call for another account is
  `wrong_account`, another device or operation `wrong_context`, and ends it); and the core **bounds** it, whatever the caller does: ten minutes of
  the caller's `now` (`expired`), eight sets an instance, 65,536 entries of an import's (records left out as unreadable count as entries) and 1,048,576 of a hand-off's, and
  256 MiB of weight for all an instance's sets together (`too_large`). Every refusal ends the set it was for. `drop()` of a set
  no operation named is the one way to end it, and one that an operation consumed drops to nothing. `holdLogins` and `verifyHandoff` take `now`.
  The module grew with 1.59's by 7.5 KiB raw and 2.6 KiB gzipped, and with 1.60's by about 6 KiB raw and 0.9 KiB gzipped (1223561 bytes raw by a fleet build without the
  remapped paths and 440800 gzipped in CI, against 1217163 and 439880 by 1.59's): see the budgets in `test/node/budget.test.ts`.
- **One-time codes and allowances** (crypto objects spec 1.9, rules 174 to 185). New on `SyloCrypto`, holding no key:
  `registrableDomain(host)` by the public suffix list this build pins (`public_suffix`), `loginMatch({ origins, allow, origin })` (`exact`,
  `site`, `sibling` or `none`), and `readKeyUri({ text })`, what a key URI or typed key says of a seed without its secret (`invalid_otp`,
  `unsupported_otp`). New on both device kinds: `sealOtp({ chain, id, version, text, choices, now })`, a seed sealed from the text itself,
  read in the core; `openOtpLabels(...)`, its labels, never its secret; `sealOtpFill({ ..., key, run, fill, field, origin, top, now })`, its
  code at the device's clock sealed for one fill; `showOtpCode({ chain, id, version, seen, envelope, now })`, its code at the device's clock for the person's own
  screen, with when the step ends, its digits and its step, never its secret (the caller checks the person first); `allowOrigin({ chain, kind, id, version, seen, envelope, origin, scope, now })`, a login's
  or seed's next version allowed on one more origin or its registrable domain (`already_allowed`, `wrong_origin`); and `sealLoginFill`, a
  saved login sealed with its allowance, as `sealVaultFill` seals it but for the origin. **`openVaultItem` and the generic `open` now throw
  for a seed's record,** and `sealVaultItem` for the kind `otp`, so no seed's secret crosses into JavaScript once sealed. The emailed code
  your Sylo seals (rule 185) is `sealFill`'s, unchanged. The module carries the list's rules, about 150 KB: it grew by 194 KiB raw (61 KiB compressed) to 835 KiB and 300 KiB, its budgets are 848 KiB
  and 308 KiB, and a new instance starts with 448 KiB of memory, its budget, where it took 384 KiB before the Hub's reader and 256 KiB before the list.
- **The Hub's reader** (hub spec 1.0). New on `SyloCrypto`, none holding a key: `verifyHead({ head, keys, env, accepted, held, now })` checks a
  signed `hub-head` as the hub spec's rule 6 lists (`wrong_env`, `unknown_key`, `bad_signature`, `invalid_object`, `rolled_back`,
  `not_yet_valid`, `expired`, after rule 48's codes), `checkHubIndex(text)` reads an index by rules 9 and 16 (`unsupported_version`,
  `invalid_index`; the ids read and each entry skipped with its code) and `checkHubEntry({ entry, body, withdrawn })` checks one entry's JSON text
  and its body (`invalid_entry`, `withdrawn`). A head with the generation and `seq` already accepted passes only with `held`, the head's own bytes (without them it is `rolled_back`). `checkHubIndex` takes an index of the spec's 4 MiB whatever the instance's `maxCallBytes`, and refuses one of more than 400000 values as `invalid_index`, since its tree costs memory by values, not bytes; text that hides itself (format and separator characters) is `invalid_entry` in every text of an entry and in a skill's body. The module grew by 28 KiB raw (12 KiB compressed) to 981 KiB and 352 KiB, its budgets are 984 KiB
  and 354 KiB.
- **Cards** (crypto objects spec 1.5, rules 148 to 161). A card is a vault item of the kind `card`, with calls of its own on both device
  kinds: `sealCard({ chain, id, version, contents: CardContents, now })`, `openCard({ chain, id, version, seen, envelope })` and
  `openCardLabels(...)`, its labels its brand, last four, expiry, name and title, never its number or address (rule 150); one with a member
  for its code is `card_code` (rule 149). The login calls and their types are unchanged. Also new on both device kinds:
  `cardAction({ chain, request, card, exp })`, a purchase's action object made on the device
  from a `PaymentRequest` and the card's record id, the card only as its blinded reference (rules 152 to 154). New on `BundleChain`:
  `verifyCardApproval({ approval, action, request, now, used, since })`, the handler's check (rule 155: `wrong_device` for keys kept in software, `wrong_action`). A
  phone's instance alone (`@sylo/crypto-mobile`) has `SyloCrypto.holdCardCode(code)` and `PlatformDevice.payWithCard(input)`, which sends the
  card with the core's own HTTPS client and hands back `CardPaid`; this module throws for both, as it has no client and no card store. The
  module grew by about 7 KB raw; with the trace seal's 5.5 KB, it is 640 KiB raw and 239 KiB compressed, and its budgets are 648 KiB
  and 244 KiB.
- **Signing in with another company's account** (crypto objects spec 1.53, rules 293 and 294). New on both device kinds:
  `ssoAction({ chain, request: SsoRequest, exp })`, an `sso` action made on the device from the sign-in the paired Chrome saw (its frame's origin, the
  top page, the company from the fixed list, and the Vault's account for it when there is one). New on `BundleChain`:
  `verifySsoApproval({ approval, action, request, now, used, since })`, the paired Chrome's check (rule 294: `wrong_device` for keys kept in software, `wrong_action`).
- **The debug trace seal** (crypto objects spec 1.4, rules 144 to 147). New on `SyloCrypto`: `sealTrace({ key, account, id, plaintext })`,
  a trace of at most 1 MiB sealed to the team's 32-byte public key with no secret (`invalid_object` for an account or id that isn't 1 to 128
  characters of letters, digits, `-` and `_`, `too_large`, `invalid_key`); `createTraceKey()`, the team's trace key behind a `TraceKey`; and
  `importTraceKey(file)` (`malformed`). `TraceKey` has `public`, `kid`, `export()`, the 36-byte file the team keeps offline, and
  `open({ account, id, envelope })`, which refuses with `wrong_recipient` for a trace sealed to another key, `wrong_context` for another
  account or id, `auth_mismatch` for an authenticated envelope and `open_failed` for a changed one; `drop()` wipes the secret. Nothing
  changes for other callers. The module grew by about 5.5 KB raw (1.7 KB gzipped); its budgets stay 628 KiB raw and 236 KiB compressed.
- **Saved passwords kept out of JavaScript, and a guard on signing** (crypto objects spec 1.3, rules 141 to 143). New on both device kinds:
  `openVaultLabels({ chain, kind, id, version, seen, envelope })`, a record opened as `openVaultItem` opens it, giving `labels` alone: a
  login's `item`, `version`, `at`, `origins`, `username` and `title`, its password and note wiped in the core (rule 142); and
  `sealVaultFill({ chain, id, version, seen, envelope, key, run, fill, field, origin, top, exp, now })`, a saved login sealed for one fill
  straight from its record, giving only the seal (rule 143: `wrong_run`, `wrong_kind`, `invalid_object` for an `exp` outside the 10 minutes
  after `now`, the record's codes, `wrong_origin`). **`signHead` and `signChangeHead` now throw for a head that lists an epoch of `vault`
  without `ext.vault` as a security version** (rule 141), which would end the vault on every device; a caller that carries `last().vault` on,
  as rule 120 asks, sees no change. `FillKey.openFill` refuses a seal over 16400 bytes (`too_large`) before reading it. The module grew by
  about 7 KB raw; its budgets are 628 KiB raw and 236 KiB compressed.
- **The vault and the fill seal** (crypto objects spec 1.2, rules 119 to 128). New on both device kinds: `signVaultHead({ chain, from, at })`,
  the head adding the vault to an account made before it (rule 119); `sealVaultItem({ chain, id, version, contents, now })`, a version of a
  login or a never-fill site sealed to the current `vault` epoch (the core makes the record's id when `id` is null); and
  `openVaultItem({ chain, kind, id, version, seen, envelope })` (rule 123: `wrong_item`, `stale_item`). Both throw before the vault is added.
  `BundleChain.vaultSecurity()` reads the vault's security version head by head (rule 120: `vault_downgrade`, `vault_unsupported`), and
  `ChainHead.vault` is the last head's. A genesis whose epochs include `vault` carries the version, and `signChangeHead` carries it on;
  **a head built for `signHead` after the vault was added must carry `ext.vault` too** (`last().vault`), or every device refuses the vault
  on that chain. For the browser box's filler: `createFillKey({ run, start })` gives a `FillKey`, whose secret stays in the instance, with
  `openFill({ fill, field, origin, top, now, sealed })` (rule 128: `wrong_fill`, `expired`, `wrong_origin`, `wrong_kind`). For a device:
  `checkFillKey({ key, run })` and `sealFill({ key, run, fill, contents, now })` (rules 125 and 126). `decodeObject` takes `"vault-item"`,
  `"fill-key"` and `"fill"`. The module grew by about 29 KB raw; its raw budget is 620 KiB. Nothing changes for other callers.
- **The joiner's head** (crypto objects spec, rule 112). A device's `Pairing.openTransfer` also gives `head`, the transfer's head as the
  box carried it (its id is `summary.head`), so the joining device posts it itself (`post_bundle_head`, the backend API spec's pairings).
  The phones' binding gives it too, through the same call. Nothing changes for other callers.
- **Canonical CBOR for stored values** (crypto objects spec, rules 1 to 9). New: `encodeCbor(value)` and `decodeCbor(bytes, limit)`, the
  profile's one encoding of a value and its strict reading, for what another spec stores as one, such as the sealed `device` and `login`
  records of the device list (backend API spec, rule 138). No key is involved. Nothing changes for other callers.
- **Pairing** (crypto objects spec 1.1, rules 105 to 118). New: `createPairing({ kind, me, exp })` (the pairing id, the code's secret and
  this side's share, all made in the core) and `joinPairing({ kind, initiator, exp, pairing, secret })` give a `Pairing`, which runs one
  side: `finish({ peer, now })` (CPACE-RISTR255-SHA512), the joiner's `offerDevice`, `offerDevDevice` or `offerBrowser`, the approver's
  `openOffer`, `transferDevice` (the ARK goes from the device's object into the sealed box inside the core) and `transferBrowser`, and the
  joiner's `openTransfer`, which gives a device (`PlatformDevice` or `DevDevice`) and the chain to its head, or a browser's grant. Each
  step runs once. `BundleChain.changeMembers` and `signChangeHead` on both device kinds make the approver's device-change statement
  (`prepare` and `sign` take the type `"device-change"`) and the head carrying it. A browser's companion proof: `prepareCompanion` and
  `finishCompanion` (WebCrypto signs between them), and `BundleChain.verifyCompanion`. The module grew by about 68 KB raw (25 KB gzipped);
  its budget is 608 KiB raw and 232 KiB gzipped. Nothing changes for other callers.
- **A browser joins as a vault-only device** (crypto objects spec, rules 246, 253 and 254, with rules 110 and 111). The joiner's key page calls
  `Pairing.webJoin({ background, passkey, scopes, until })` (the keys are 65 bytes; the core makes the entry's id and a recipient whose secret it keeps)
  for `{ entry, body, challenge }`, has the passkey sign `challenge`, and sends `webOffer({ label, signed: { sig, ad, cd } })`. The approver's
  `openOffer` checks the `web-join` against its chain's environment and adds `web: { scopes, be, bs, until }` to its answer (null for any other
  offer); `transferWeb({ chain, head, device })` seals the secret of each epoch the head lists of the scopes the join asked for, never the ARK
  (`transferDevice` refuses a web entry's offer). `openTransfer` gives `{ joined: "web", webDevice, chain, summary, head, scopes }`: a `WebDevice`
  held in the instance (handle kind `web_device`) whose secrets no call returns. Nothing changes for other callers except `openOffer`'s new member.
- **Hands grants for the person's own Chrome** (crypto objects spec 1.15, rules 200 to 204). The intent kind `hands` names the extension's
  session key and no scope; the tape ops are `hands.prepare`, `hands.finish` and `hands.verify`, and the wrappers are `prepareHands`,
  `finishHands` and `BundleChain.verifyHands`, which take the arguments of the companion ones (`prepareHands({ account, grant, browser, aud,
  challenge })` gives `{ body, message }`; `finishHands({ body, browser, signature })` gives `{ proof }`; `verifyHands({ intent, now,
  cancelled, proof, activation, challenge })` (`challenge` is required, rule 202) gives the verified grant, with `label`, null unless a hands grant has one). The proof is of the
  type `hands`, so it never passes as a companion proof. The pairing ops carry the ask: `offerBrowser({ label, browser, hands: true, lasting: true })` (the offer carries the critical `!hands`, so an older approver refuses it, and, with `lasting`, the non-critical `lasting`, which an older approver ignores: the extension accepts a grant that lasts, rule 264),
  `openOffer(...)` answering `hands` and `lasting`, `transferBrowser({ chain, grant, head })` (`head`, the bytes of the chain's last head, which the hands
  grant names as its `bundle`, is required for a hands grant and refused for a web one) and `openTransfer(...)` answering, for a browser,
  `kind` (`"web"` or `"hands"`), `head`, `label` and, for hands, `pin` (`{ account, seq, head }`, the extension's pin, to check every later head against with `openChain`; `openTransfer` also checks the grant's signature against the keys the head lists). `open_deposit` and `redeem_deposit` refuse a hands intent. A phone needs a build with
  this core to sign one: a JavaScript-only update can't carry it.
- **An extension's signed fill key** (crypto objects spec 1.15, rules 205 and 206). The extension signs its filler's one-time key with the
  hands grant's session key: `FillKey.prepareHostKey({ account, grant, browser, exp })` gives `{ body, message }`, WebCrypto signs the message
  with the session key, and `finishHostFillKey({ body, browser, signature })` gives `{ signed }`. A device checks it before it seals a login to a
  computer's filler: `BundleChain.verifyHostFillKey({ intent, now, cancelled, signed, run })` (`intent` the hands grant, `run` the sign-in
  request's) gives `key`, the fill key to hand to `sealFill`, `sealVaultFill` and the other fill seals, with its `id`, `kid`, `run`, `start`, `keyExp`
  and the `grant` as `verifyIntent` gives it (`device`, `role`, `label`, `exp`); a signed key that is not this grant's, is for another run or has
  ended is refused (`wrong_intent`, `unknown_key`, `bad_signature`, `wrong_run`, `expired`), and the device seals nothing without it. Both
  bindings serve it through the same tape ops: `host_fill_key.prepare`, `host_fill_key.finish` and `host_fill_key.verify`.
- **Place tokens, web intents and device-change statements** (backend API spec 1.6, rule 141; crypto objects spec 1.1). New:
  `ServiceKey.signPlace({ key, at, country, region?, city? })`, the edge's place token, whole (a region or city that doesn't fit is left
  out), and `verifyPlace({ keys, now, place })`, the backend's check of one, `place_refused` for anything but a fresh token an edge key
  signed. Every chain check now runs rule 65's step 8 on a head carrying a device-change statement (`change_mismatch` among its codes), and
  `decodeObject` takes `"device-change"`. An intent may be a web intent (`kind: "web"`), which `verifyIntent` takes in the background and
  reader roles; `VerifiedIntent` gained `browser`, its session key, null for every other kind. Nothing changes for other callers.
- **Devices whose keys the platform holds.** New: `createDevice({ keys })`, `recoverDevice({ chain, words, wrap, keys })` and
  `deviceFromDev({ dev, keys })` give a `PlatformDevice`: the account's ARK, its id and its keys' public halves in the core, and the keys in
  the phone's hardware. `prepare(type, members, role)` gives what the platform's key signs (`message`) and the object's `body`;
  `finish({ type, role, body, signature })` takes the platform's DER signature back, makes its s low (crypto objects spec, rule 15), checks
  it under the device's key and gives the signed object (`bad_signature` for another key's, `unknown_key` for a body naming another key).
  What a device keeps between launches it seals to the platform's P-256 vault key (`sealVault(vaultPk)`), and `requestVault(vault)` then
  `openVault({ request, vault, shared })` open it with the vault key's ECDH answer to a point the core blinds afresh each time, so the ARK
  reaches the core without passing through JavaScript (`vaultKey(vault)` names the key a vault is sealed to). The module grew by about 33
  KB raw (12 KB gzipped) for them; the raw budget is 512 KiB. Nothing changes for other callers.
- **The same surface on phones.** `SyloCrypto.fromNative(make, options)` gives a `SyloCrypto` over a native instance of the core that
  `make` makes (a `NativeInstance`: `call` takes the same tapes as the module, `end` drops everything), with `instantiate`'s options and
  refusals; `@sylo/crypto-mobile` (`crypto/mobile`) makes them on iOS and Android. A native instance's `memoryBytes` is 0. Text is read
  with this package's own UTF-8 decoder where the runtime has no `TextDecoder` (Hermes), refusing what a fatal `TextDecoder` refuses.
  Nothing changes for callers of `instantiate`.

- The core's `internal` code (a state its own checks rule out, or a call it can't serve) throws `SyloCryptoError` instead of returning
  `{ ok: false, code: "internal" }`, since no spec names it; and `Activation.rewrap` refuses an unauthenticated envelope (`not_authenticated`),
  as your Sylo re-wraps only what it reads. The module's ABI is 2 (it exports its stack's bounds); the package refuses a module built for
  another, and the two are built together.
- **An instance serves one environment, fixed when it is made.** `SyloCrypto.instantiate(module)` became
  `SyloCrypto.instantiate(module, { environment })`, one of `local`, `preview`, `staging` and `production`. Every chain the instance opens is
  checked as that environment's verifier checks one, so `ChainInput` lost its `production` member (`verifyBundle({ heads, production, pinned })`
  is now `verifyBundle({ heads, pinned })`, and the same for `openChain`), and `BundleChain.checkDeployment(environment)` is gone: a
  production instance refuses a chain listing a dev device (`dev_device`) when it opens it and at every head it extends it with, so there is
  nothing left to call.
- The test build is refused unless the instance is made with `allowTestInputs: true`, and always for `production`; it left the package's
  exports (`@sylo/crypto/sylo_crypto_vectors.wasm`), and `loadModule()` from `@sylo/crypto/node` takes no argument and loads the release
  module.
- A call whose arguments take more than `maxCallBytes` (2,162,688 by default; an option of `instantiate`, from 4,096) throws
  `SyloCryptoError` before any of it reaches the instance.
- `ServiceKey.sign` throws, and `verifyRequest` throws, for a method, target or other field holding a line feed: two such requests could
  share one signed string. No request the backend routes has one.
- **Your Sylo's keys follow their sources.** `Activation.open` takes `now`, and a key opens or seals only while some intent that gave it is
  live: before its `exp`, and signed by a key the chain's last head still lists. `forgetUnlisted(chain)` became `forget({ chain, now })`,
  which also forgets dead sources; `dropIntent` also drops what sub-intents and renewals of the intent gave; `dropRoutine` and `dropTask` are
  new. The writer seals only with the secret the last head lists for the current epoch.
- **Key release is stateless (rule 83).** `KeyRelease.openDeposit` is the arrival check and gives `scopes`; `redeem` checks the deposit
  again against the newest chain and gives what its last head still lists (`releasable`); `release` takes the redemption's own inputs
  (`DepositInput`: chain, intent, parent, cancel records, `now`, deposit) with the receipt's fields, redeems, releases only what that
  redemption gives, and keeps nothing, so no earlier redemption has a say. It refuses another account's chain (`wrong_account`) or no epoch
  at all; the receipt's `at` is `now`. `forget` is gone. `Activation.openRelease` takes a renewal's `parent`, whose id must be the
  renewal's (`wrong_parent`): a renewal's keys then serve that routine or task and stop when either signer leaves the chain. Every key a
  source gave counts only under the source's own account's chain.
- `DevDevice.signHead` throws for a head that doesn't list the device with `dev`; `DevDevice.open` reads unauthenticated only an Unlock Log
  entry. Each throws with its reason, before the core is asked.
- **The key-release Worker's keys come from its master secret** (key release spec, rule 2): `importKeyRelease({ signing, recipient })`
  became `importKeyRelease(master)`, which derives both keys in the core from one generation's 32-byte master secret. New:
  `createKeyRelease()`, a new generation's master secret (given out once) with its keys; `KeyRelease.signKid` and `recipientKid`; and
  `keyId(alg, pk)`, a public key's key id, so a verifier picks the generation a receipt's `by` names without hashing in TypeScript.
- New: `Activation.sealWaiting`, which seals what waits again, authenticated (below).
- New: `instance.renew()`, `instance.environment`, `createServiceKey()`, `checkEd25519PublicKey(key)`, `useKey(idem, n)`, and
  `decodeEnvelopeHeader(prefix, length)`, which decodes an envelope's header from its first 4096 bytes and its whole length, refused as
  `decodeObject("envelope", ...)` refuses the whole envelope, for one too large to pass in a call.
- `verifyRequest` and `ServiceKey.sign` take the body's SHA-256 (`bodyDigest`, 32 bytes) in place of `body`, for a backend or edge that
  hashes a body as it streams and never holds it: the signed string holds only that SHA-256 (rule 12), so the signature and the check are the
  same, and the call stays far below `maxCallBytes`. `requestDigest` takes it too (crypto objects spec, rule 96 hashes only `H(body)`), for
  a request proof over a body past the cap. Each takes exactly one of `body` and `bodyDigest`, and throws for both or neither.
- **Every call is in the instance's environment.** `verifyRequest`, `ServiceKey.sign`, `requestDigest` and `verifyHandoff` lost their `env`
  (`requestDigest`'s `environment`) member and sign, digest and check as the environment the instance was made for. A caller's object that
  still holds an own `env` or `environment` naming another throws.
- **`pinned` is required, a pin or null:** `openChain({ heads, pinned })` and `verifyBundle({ heads, pinned })`, so every caller says whether
  it holds the account's pin (rule 66); leaving it out throws. A chain's input still holding the old `production` member throws.
- **A pin holds its head's `seq` and id, both or neither:** `Pin` is `{ account } | { account, seq, head }`. One with `head` and no `seq`, or
  `seq` and no `head`, throws: it used to pin the account alone, without rule 66's rollback and fork checks.
- **A chain's state is bounded over its life:** its heads may list at most 256 distinct scopes and 256 distinct known keys between them (rule
  65), and a head past either is refused, `chain_too_large`, by `verifyBundle`, `openChain` and `extend`. `BundleChain.bytes()` is new: what
  a held chain holds as the core counts it: about half of the memory it takes, or more (49% to 96% in the shapes measured), so a cache
  that weighs chains by it should allow for twice the count. A chain at both bounds counts about 100 KB.
- **The other members that narrow a check are required as well,** each given even when empty: `cancelled`, the verifier's cancel records, in
  `KeyRelease.openDeposit`, `redeem` and `release` (`DepositInput`) and in `BundleChain.verifyIntent` (an empty list for none); `seen` in
  `verifyRequest` (an empty list for a caller whose own store checks nonces); `since` in `BundleChain.verifyApproval` (null for a handler
  that keeps no storage). Leaving one out throws.
- **A caller's object is read only for its own members** (`Object.hasOwn`), and a member only a prototype or a class's getter holds throws,
  naming it. Read as absent, as it was, such a member dropped a cancel record, a pin's head or a nonce seen without a word; and a polluted
  `Object.prototype` can add none: no `bodyDigest`, log item's `blob`, pin, parent or `allowTestInputs`. Give each as the object's own member
  (a spread of a class's instance leaves its getters out). A log item naming both a blob and a record version throws.
- **An instance opens whatever it seals.** A seal's arguments (`Activation.seal`, `DevDevice.seal`, `DevDevice.logEntry`,
  `BundleChain.sealToCurrent`, `BundleChain.sealLogEntry`) take at most `maxCallBytes` less the room opening its envelope takes: 2 KiB, and
  16 bytes for each 64 KiB of the cap (2,576 bytes by default). A seal past that throws before any of it reaches the instance. A call's
  arguments past the cap throw `CallTooLong`, a `SyloCryptoError`: the same work in smaller calls goes in.
- **`drop()` names the kind it drops,** and the core refuses a handle of another kind or of none. Dropping an object again, once `drop()` or
  its instance's `dropAll()` dropped it, does nothing, so a cleanup in a `finally` never throws over the error that brought it there; every
  other call on it throws. `isDropped(held)` says whether it is gone. A held object has no member that reaches its instance (no `link`, `handle` or `call`).
- **What an instance and its objects show is fixed:** `Activation.keyObject` and `id`, and `KeyRelease.signPk` and `recipientPk`, are
  getters that give a copy at each read, and the instance and every object it gives out are sealed, so no caller adds a member that changes
  what the next one reads. Sealed rather than frozen: a bundle that lowers private names to own properties (Expo's web preset does) keeps
  them writable, and every call works there too.

## One instance, one memory

Every key the module holds lives in the linear memory of the `WebAssembly.Instance` that made it, behind a handle; JavaScript holds a number,
never the key. An instance's memory belongs to that instance alone, so:

- **A holder of one person's keys makes an instance of its own.** Your Sylo's Durable Object makes its instance in its constructor and keeps
  it in an instance field, never in module scope: objects of one class share an isolate, and an instance in module scope would put every
  person's keys in one memory, where one object's `dropAll()` would wipe everyone's. The compiled module holds no data and is shared.
- **Keyless work may share one instance:** the backend's checks, and the edge's service-request signature, whose key isn't a person's.
- **An instance serves one environment**, named when it is made; a production instance refuses every chain that lists a dev device (crypto
  objects spec, rule 63), whatever a call says.
- **`dropAll()` wipes every key at once** (the idle tail). Dropping the instance itself doesn't wipe its memory; call `dropAll()` first, or
  `renew()`.
- **Anything thrown inside a call ends the instance.** A trap, an exception from the randomness import, or a call coming back into the
  instance while one runs (only the randomness import could make one): the call that was running throws `SyloCryptoError`, the instance zeroes
  its whole memory, so no key or plaintext survives it, and refuses every later call. Make a new one, with `renew()`. A call that comes back in
  never starts, and nor does one whose own arguments' getters ended the instance while they were read. A broken contract (misuse) throws
  `SyloCryptoError` too but ends nothing: the next call works. The instance draws randomness from the `crypto.getRandomValues` there was when
  it was made, whatever replaces it later.
- **Never at a Worker's global scope.** workerd draws no randomness there, and making an instance draws some, so `instantiate` at global
  scope throws as the Worker starts (`test/workers/global-scope.test.ts`). Make it in a constructor or a handler.
- **A handle works only with the instance that made it,** and only the object a method belongs to: every method builds its call's arguments
  member by member, so no member of a caller's object, such as a stored row or a parsed body with a `chain` or `handle` member, can name
  another object, and reads a member the caller may leave out only as its own, so nothing on a prototype stands in for it. The package keeps
  each object's handle and its way into the instance where no caller reaches them. Handles start at a random offset in each instance.

A new instance starts with 448 KiB of memory (a 128 KiB stack and the module's data, the public suffix list's 150 KB of rules among it). Memory grows
while a call needs more and never shrinks: sealing or opening an envelope takes about four times its plaintext at once, plus 512 KiB, and
the instance keeps that size. A call's arguments take at most `maxCallBytes`, 2,162,688 bytes by default: the largest head a chain can hold
(2 MiB) with room for the rest, and a record's largest envelope (1 MiB) twice over. A seal takes 2,576 bytes less, so its envelope opens in
one call: by default the largest plaintext a seal takes is 2,159,906 bytes (with a record's context), whose envelope is 2,160,675. Measured
on the release build in Node: one seal at the cap takes a new instance to 8,912,896 bytes, one open of that envelope the same, and a service
signature over the largest body a call takes to 6,160,384. Calls of different sizes leave more taken than one at the cap: 60 seals each
followed by its open, of plaintexts from 0.3 MB to the largest, settle at 15,400,960 bytes (14.7 MiB) after a dozen, and the same 60 in
rising order of size reach 17,104,896 (16.3 MiB), in Node and in workerd alike; either stays, `dropAll()` included. So a Durable Object's
instance can reach 15 to 17 MiB of an isolate's 128 MB that many objects share, until it is renewed. A chain whose heads together pass the cap
opens with its first heads and is extended with the rest. A holder that needs more for one instance raises the cap for it: a service request's
signature hashes its whole body in the instance unless the caller passes its SHA-256, so the edge's signing instance and the backend's checking
instance, given bodies, need the largest body they sign or check (6,291,456 bytes for a changeset; 67,108,864 for a blob, which no Worker can
hold whole). `test/node/budget.test.ts` holds the module's size and memory budgets.

**Giving memory back.** Since an instance never shrinks, a holder replaces one that grew, at its idle tail, when its keys are dropped
anyway: `renew()` zeroes the whole memory, ends the instance (its handles throw from then on) and returns a new one of the same module and
options, back to 448 KiB. In a Durable Object:

```ts
// The idle tail: every key wiped, and a memory grown past 4 MiB (by a call of about 1 MiB or more) given back.
this.#crypto.dropAll();
if (this.#crypto.memoryBytes > 4 * 1024 * 1024) {
  this.#crypto = this.#crypto.renew();
}
```

What stays in an instance's memory between calls is what its handles hold, and nothing else: the module's allocator wipes every block it
frees, the package wipes the whole stack after every call, when no frame is live on it, and the output buffer once it has read it. So once
`dropAll()` returns, no key and no plaintext is left anywhere in the memory, whatever copies the crypto libraries made on the way.
`test/shared/memory.ts` and `test/shared/scan.ts` read the memory from outside to check it: every secret a test can derive, every window of
every plaintext, between calls and after `dropAll()`.

**On the JavaScript side** the package wipes the buffers it makes: a call's encoded arguments, the copy of its result it reads, and the UTF-8
bytes of every text it encodes or decodes, recovery words among them. What it can't wipe is a string: the recovery words `recovery()` returns
and `recoverDevDevice` takes are strings, and their copies stay in the JavaScript heap until the engine reuses that memory. Bytes a caller
passes in or gets back (a secret it imports, a plaintext, a dev device's file) are the caller's to wipe.

## Loading the module

- **Workers:** import the `.wasm` file; the bundler compiles it into a `WebAssembly.Module` at deploy time. A Durable Object makes its own
  instance in its constructor, with the environment it runs in:

  ```ts
  import module from "@sylo/crypto/sylo_crypto.wasm";
  import { SyloCrypto } from "@sylo/crypto";
  import { DurableObject } from "cloudflare:workers";

  export class Sylo extends DurableObject<Env> {
    // This object's alone: never in module scope, which every object of the class in the isolate shares.
    #crypto: SyloCrypto;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      this.#crypto = SyloCrypto.instantiate(module, { environment: env.ENVIRONMENT });
    }
  }
  ```

- **Node:** `loadModule()` from `@sylo/crypto/node` reads and compiles the package's own release module.

  ```ts
  import { SyloCrypto } from "@sylo/crypto";
  import { loadModule } from "@sylo/crypto/node";
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
  ```

- **The key page** (apps/keys) loads `sylo_crypto_key_page.wasm` instead: its build (`build.mjs`) names that file, its tests take
  `loadKeyPageModule()`. It is the release module with the calls a key page makes with a web device's talk handle and its store of chats (the
  client protocol's rule 1176), which `sylo_crypto.wasm` leaves out: only a key page holds such a handle, so no Worker carries a chat's reading
  side.

`pnpm build:wasm` builds the three `.wasm` files into `dist/wasm/` (they aren't committed), once the crate gates have passed in the same
checkout (the root [`README.md`](../../README.md#set-up)); the Rust job in CI builds them after the crate gates.
`sylo_crypto_vectors.wasm` is the test build, with the core's vector dispatcher and the test-only inputs, and with the calls only a full
device makes (a rotation, a line's statements, a card, talk keys), which the release module leaves out: the app's own tests run a phone's part
on them. It isn't among the package's exports: the vector tests load it from `dist/wasm/` by path. `instantiate` refuses it unless the caller passes `allowTestInputs: true`, which
only tests and the tools that stand in for a phone do, and always for `production`; `testInputs` says which build an instance is.

## Results and errors

Every operation that can refuse returns a `Result<T>`: `{ ok: true, ...T }`, or `{ ok: false, code }` with the spec's error code
(`docs/specs/crypto-objects/v1.md`, `docs/specs/backend-api/v1.md`). A `SyloCryptoError` is thrown only for a broken contract: an argument
of the wrong shape, a call past its size cap, a dropped handle or another instance's, a member naming another environment, an instance that
ended. Only an instance that ended refuses the calls after it; any other broken contract leaves the instance as it was. Bytes are `Uint8Array`, times
are integer milliseconds.

## The surface

```ts
class SyloCrypto {
  static instantiate(
    module: CompiledModule,
    options: { environment: Environment; maxCallBytes?: number; allowTestInputs?: boolean; server?: Uint8Array; activations?: "proven" },
  ): SyloCrypto;
  // The same over a native instance of the core, for the phones (crypto/mobile): the same options and refusals.
  static fromNative(make: () => NativeInstance, options: InstanceOptions): SyloCrypto;
  readonly testInputs: boolean;
  readonly environment: Environment;               // "local" | "preview" | "staging" | "production"
  readonly memoryBytes: number;
  dropAll(): void;
  renew(): SyloCrypto;                             // this one's memory zeroed and its handles dead; a new one, small again

  // A new service key, from the core's randomness: its secret once, for the Worker's secret store, and its public key, for the backend's list.
  createServiceKey(): { secret: Uint8Array; publicKey: Uint8Array };
  // The edge's service key, imported once from the Worker's secret (the caller wipes `secret` after).
  importServiceKey(secret: Uint8Array): ServiceKey;
  // An item's words (people spec, rule 64): a typed text made ready, and the body of each kind written and read.
  itemText(text: string): string;
  writeItemBody(item: ItemBody): Result<{ body }>;
  readItemBody(input: { kind: string; body: Uint8Array }): Result<ItemBody>;
  // Rule 14's check of an Ed25519 public key, for keys loaded from configuration (the backend's session-token keys): `invalid_key` or ok.
  checkEd25519PublicKey(key: Uint8Array): Result<{}>;
  // A person's own server (crypto objects rules 363 to 369). The instance's server, from its options (undefined for none).
  readonly server: Uint8Array | undefined;
  // The one normalisation of a typed address into an origin, and a server's id and fingerprint from its identity key.
  normaliseOrigin(address: string): Result<{ origin }>;
  serverFingerprint(identity: Uint8Array): Result<{ server; fingerprint: string }>;
  // A nonce the core keeps for one HTTP proof; the check against the pin, which spends it. `marked`: rule 369's mark is now on.
  serverChallenge(origin: string): Result<{ challenge: ServerChallenge; nonce; origin }>;
  verifyServerProof(input: { challenge: ServerChallenge; proof }): Result<VerifiedServerProof & { marked: boolean }>;
  // A connection's nonce, kept until the connection is dropped; its `verify({ proof, activationKey })` gives a ProvenActivation.
  serverConnection(input: { origin; account }): Result<{ connection: ServerConnection; nonce }>;
  // A server's identity key: its seed given out once; imported, it signs proofs on an instance whose `server` is its id.
  createServerKey(): { secret; identity; server; fingerprint };
  importServerKey(secret: Uint8Array): ServerKey;                    // public(), prove(members)
  // Pairing (rules 105 to 113): a side that makes the pairing and shows its code, or one that typed or scanned it.
  createPairing(input: { kind: "device" | "browser"; me: "joiner" | "approver"; exp }): { pairing: Pairing; id; secret: string; share };
  joinPairing(input: { kind; initiator; exp; pairing; secret }): { pairing: Pairing; share };
  // A browser's companion proof (rule 117): the core's body and message, WebCrypto's signature (r and s, any s), the proof.
  prepareCompanion(input: { account; grant; browser; aud; challenge }): Result<{ body; message }>;
  finishCompanion(input: { body; browser; signature }): Result<{ proof }>;
  // The backend's check of a place token a joiner passed on (backend API spec, rule 141), against its service keys and whose each is.
  verifyPlace(input: { keys: Record<string, { pk; caller: "edge" | "keyrelease" }>; now; place: PlaceToken }): Result<{ country; region; city }>;
  // The backend's check of a service request (rule 15), up to its nonce, which the backend's atomic insert of `nonce` decides, as the
  // instance's environment's backend checks one.
  verifyRequest(request: ReceivedServiceRequest): Result<VerifiedServiceRequest>;   // `body` or `bodyDigest` (its SHA-256), and `seen`
  // The digest a request proof or an activation request signs (crypto objects spec, rule 96), in the instance's environment.
  requestDigest(request: { method: string; target: string } & ({ body: Uint8Array } | { bodyDigest: Uint8Array })): Uint8Array;
  // Rule 48's decoding, with no signature checked; an envelope's id covers its payload.
  decodeObject(type: ObjectType, bytes: Uint8Array): Result<DecodedObject>;
  decodeEnvelopeHeader(prefix: Uint8Array, length: number): Result<{ object; headerLength }>;  // its first 4096 bytes, and its whole length
  // Rule 282's header of a package's part, checked with no key as the one the store's id names; `prefix` and `length` as above.
  decodePackagePartHeader(input: { prefix; length; account; package; part: number }): Result<{ kid; headerLength }>;
  // The canonical encoding and id of an approval's action or an activation key object.
  encodeObject(type: "action" | "activation-key", members: TapeMap): Result<{ bytes; id }>;
  // Rule 79's idempotency key of use n (1 to 100) of an approval's action.
  useKey(idem: Uint8Array, n: number): Uint8Array;
  // Rules 65 and 66: a chain from its genesis, as the instance's environment's verifier, then against a pin: { account } or { account, seq, head }.
  verifyBundle(input: { heads; pinned: Pin | null }): Result<ChainSummary>;
  openChain(input: { heads; pinned: Pin | null }): Result<ChainSummary & { chain: BundleChain }>;
  headDigest(head: Uint8Array): Result<{ digest }>;         // rule 332: what a trust or rotate statement names
  membersDigest(members: TapeMap): Result<{ digest }>;      // the same, of a head about to be signed
  recoveryKey(words: string): Result<{ pk; kid }>;          // rule 330: the words' signing key, its public half
  recoveryStatement(input: { words; digest; at; rotate?: boolean }): Result<{ statement }>;
  // The Durable Object's activation (rules 43 and 102).
  createActivation(): Activation;
  // Dev devices (rule 63): new, from the file one wrote, or recovered with recovery words and the ARK wrap (rule 90).
  createDevDevice(): DevDevice;
  importDevDevice(file: Uint8Array): Result<{ device: DevDevice }>;
  recoverDevDevice(input: { chain; words; wrap }): Result<{ device: DevDevice }>;
  // Devices whose keys the platform holds (rule 31): new, recovered with the words, or taking over a dev device's account on the same phone.
  createDevice(input: { keys: PlatformKey[] }): Result<{ device: PlatformDevice }>;   // PlatformKey: { role, pk }, pk 65 bytes
  recoverDevice(input: { chain; words; wrap; keys }): Result<{ device: PlatformDevice }>;
  deviceFromDev(input: { dev: DevDevice; keys }): Result<{ device: PlatformDevice }>;
  deviceFromPlatform(input: { device: PlatformDevice; keys }): Result<{ device: PlatformDevice }>;   // a Mac's software-key device to Secure Enclave keys, same ARK
  // A phone's instance alone: the code typed for one purchase from the card store, held until the payWithCard that uses it up.
  holdCardCode(code: string): CardCode;
  // A platform device's vault: the key it is sealed to, a blinded point to ask the platform's vault key about, and the vault opened with its answer.
  vaultKey(vault: Uint8Array): Result<{ vaultPk }>;
  requestVault(vault: Uint8Array): Result<{ request: VaultRequest; point: Uint8Array }>;
  openVault(input: { request; vault; shared }): Result<{ device: PlatformDevice }>;   // uses the request up; open_failed for another key's answer
  // The key-release Worker's keys of one generation, derived from its 32-byte master secret (the caller wipes it after).
  importKeyRelease(master: Uint8Array): KeyRelease;
  // A new generation: its master secret once, for the Worker's secret store, and its keys, whose public halves go into the key set.
  createKeyRelease(): { master: Uint8Array; keyRelease: KeyRelease };
  // A public key's key id (rule 12): alg a signature algorithm's name ("ed25519") or a KEM id (32). Public data only.
  keyId(alg: string | number, pk: Uint8Array): Uint8Array;
  // The Unlock Log (backend API spec): an entry's hash (rule 66), a device's check of a served page (rule 72).
  logHash(entry: { account; seq; at; writer; prev; envelope }): Uint8Array;
  verifyLog(input: { account; pin?; kept; head?; entries; dismissed? }): Result<{ pin: LogHead | null }>;
  // The same check, a refusal answered with what found a fork (rule 73): the entry, its two hashes, and a carried pin's signer.
  checkLog(input: { account; pin?; kept; head?; entries; dismissed? }): { ok: true; pin } | { ok: false; code; fork: LogFork | null };
  // A device's check of a restore hand-off (backend API spec, rule 41), in the instance's environment.
  verifyHandoff(input: { keys; account; pending; handoff; now }): Result<HandedItems>;
  // The fill seal (rules 125 to 128): the box's filler makes its key; a device checks one and seals a login or code to it.
  createFillKey(input: { run; start }): Result<{ fillKey: FillKey }>;
  checkFillKey(input: { key; run }): Result<{ id; kid; run; start }>;              // wrong_run
  sealFill(input: { key; run; fill; contents: FillContents; now }): Result<{ sealed }>;   // exp after now, by 10 minutes at most
  // Phone calls (rules 164 to 171): what a device signs for a voice consent or a Transcendence envelope, and a recording part, sealed with
  // the scope epoch's public key alone.
  consentMembers(input: { account; bundle; take; ms; passage: string; at }): Result<{ members: TapeMap }>;
  envelopeMembers(input: { account; bundle; nbf; exp; call?: Partial<CallCaps> }): Result<{ members: TapeMap }>;   // defaults 3, 10, false, false
  beginRecordingPart(input: { kem; pk; call: string }): Result<{ recordingPart: RecordingPart; part; header }>;
  // One vector case through the core's dispatcher; the test build only.
  runVector(spec: string, operation: string, inputs: TapeMap): Result<{ outputs: TapeMap }>;
}

class ServiceKey {
  publicKey(): Uint8Array;
  sign(request: ServiceRequest): Uint8Array;       // the 64-byte Sylo-Signature, before base64url, in the instance's environment
  // The edge's place token (backend API spec, rule 141): { country, region?, city?, at, key, sig }, ready to answer GET /v1/place with.
  signPlace(place: { key; at; country; region?; city? }): PlaceToken;
  drop(): void;
}

class BundleChain {
  extend(head: Uint8Array): Result<ChainSummary>;  // one more head, as the instance's environment checks one; unchanged on a refusal
  checkPin(pin: Pin): Result<{}>;
  last(): ChainHead;
  bytes(): number;                                 // what it holds as the core counts it: about half of the memory it takes, or more
  currentEpoch(scope: string, now: number): Result<EpochEntry>;
  state(): ChainState;                             // rules 331, 338, 339 and 342: the current identity, trusted signers, rotations, floors
  replaceFork(input: { kept: BundleChain | null; rotations: number }): Result<{}>;   // rules 341 and 342: this chain, the backend's, over `kept`
  vaultSecurity(): Result<{ security }>;           // rule 120, head by head: 0 before the vault is added; last().vault is the last head's
  verifyRequestProof(input: { proof; request; presence: boolean }): Result<VerifiedRequestProof>;
  verifyConnection(input: { proof; activation; challenge }): Result<SignedBy>;
  verifyIntent(input: { intent; now; parent?; cancelled: CancelRecord[] } & IntentRole): Result<VerifiedIntent>;
  verifyActivationRequest(input: { intent; activation; proof; request; receipt?: { receipt; keyreleasePk } }): Result<VerifiedActivationRequest>;
  verifyCancel(cancel: Uint8Array): Result<VerifiedCancel>;
  changeMembers(input: { add: TapeMap; at } | { remove: Uint8Array; at }): Result<{ members: TapeMap }>;   // a device-change statement's, to sign
  verifyCompanion(input: { intent; now; cancelled: CancelRecord[]; proof; activation; challenge? }): Result<VerifiedIntent>;   // rule 118
  verifyApproval(input: { approval; action; kind; connection; run; now; used; since: number | null }): Result<VerifiedApproval>;
  verifyCardApproval(input: { approval; action; request: PaymentRequest; now; used; since: number | null }): Result<VerifiedApproval>;   // rule 155
  verifySsoApproval(input: { approval; action; request: SsoRequest; now; used; since: number | null }): Result<VerifiedApproval>;         // rule 294
  verifyCallApproval(input: { approval; action; call; run; now; used; since: number | null }): Result<VerifiedApproval>;   // rule 163: count 1
  verifyVoiceConsent(input: { consent; take; passage: string; now }): Result<VerifiedConsent>;            // rule 165
  verifyEnvelope(input: { envelope; now }): Result<VerifiedEnvelope>;                                     // rule 168
  coversCall(input: { envelope; action; now; used }): Result<{ envelope: VerifiedEnvelope; covers: boolean; why: Uncovered | null }>;   // rule 169
  verifyReceipt(input: { keyreleasePk; receipt; previous? }): Result<VerifiedReceipt>;
  logPinSigned(pin: { seq; hash; by; sig }): { signed: boolean; current: boolean; device: Uint8Array | null };
  logPinMessage(pin: LogHead): Uint8Array;                                      // what a device's key signs for its log pin (backend API rule 75)
  keyHistory(kid: Uint8Array): KeyHistory | null;  // a known key's device, whether the last head lists it, and the head that stopped listing it
  sealLogEntry(input: { entry: LogEvent; at; now }): Result<{ envelope }>;           // unauthenticated, to core's current epoch
  sealToCurrent(input: { scope; ctx; plaintext; now }): Result<{ envelope }>;        // unauthenticated, to the scope's current epoch: what waits
  drop(): void;
}

class Activation {
  get keyObject(): Uint8Array;                     // welcome's and rekey's activationKey, and Sylo-Activation; a copy at each read
  get id(): Uint8Array;                            // what an intent's or receipt's aud names; a copy at each read
  signRequest(input: { account; intent; request; at; nonce }): Uint8Array;   // Sylo-Activation-Request, before base64url
  openIntentKeys(input: { chain; intent; now; sealed }): Result<VerifiedIntent & { released: ScopeEpoch[] }>;
  openRelease(input: { chain; keyreleasePk; receipt; intent; parent?; release }): Result<{ released; receipt; intent }>;
  open(input: { chain; scope; ctx; envelope; now }): Result<Opened>;
  seal(input: { chain; scope; ctx; plaintext; now }): Result<{ envelope }>;
  rewrap(input: { chain; scope; ctx; envelope; now }): Result<{ envelope: Uint8Array | null }>;
  sealWaiting(input: { chain; scope; ctx; envelope; now }): Result<{ envelope }>;  // what waits, sealed again authenticated (rule 34)
  scopes(): ScopeEpoch[];
  dropIntent(intent: Uint8Array): void;            // a cancel, with its sub-intents and renewals; a key another source gave stays
  dropRoutine(routine: string): void;              // a cancel naming the routine
  dropTask(task: string): void;                    // a cancel naming the task
  forget(input: { chain; now }): void;             // dead sources, and epochs the chain's last head no longer lists (rule 52)
  dropKeys(): void;                                // every released key, keeping the activation's own: the idle tail
  drop(): void;
}

class DevDevice {
  export(): Uint8Array;                            // the device's file: its ARK and keys in the clear
  info(): { id; identity; identityKid; background: { pk; kid }; passcode: { pk; kid } };
  genesis(input: { at; epochs }): Result<{ head }>;
  epochEntry(epoch: { scope; epoch; from }): TapeMap;
  deviceEntry(): TapeMap;
  signHead(members: TapeMap): Result<{ head }>;
  signChangeHead(input: { chain; statement; entry?; at }): Result<{ head }>;   // the head a device-change statement asks for
  sign(type: DeviceSigned, members: TapeMap, role: "background" | "passcode"): Result<{ signed }>;
  signCancelWithIdentity(members: TapeMap): Result<{ signed }>;
  sealIntentKeys(input: { activationKey; intent }): Result<{ sealed }>;
  open(input: { chain; scope; ctx; envelope; authenticated: boolean }): Result<Opened>;
  seal(input: { chain; scope; ctx; plaintext; now }): Result<{ envelope }>;
  recovery(chain: BundleChain): { words: string; wrap: Uint8Array };
  deposit(input: { keyreleasePk; intent }): Result<{ deposit }>;
  logEntry(input: { chain; intent; at; now; pin?: LogHead }): Result<{ envelope }>;
  signVaultHead(input: { chain; from; at }): Result<{ head }>;                  // rule 119: the head adding the vault to an older account
  sealVaultItem(input: { chain; id; version; contents: VaultItemContents; now }): Result<{ envelope; id }>;   // id null: a new record
  openVaultItem(input: { chain; kind; id; version; seen; envelope }): Result<{ item: VaultItem }>;          // seen: number | null
  openVaultLabels(input: { chain; kind; id; version; seen; envelope }): Result<{ labels: VaultLabels }>;    // rules 142, 195: no password, no note
  openRecordingPart(input: { chain; scope; call; part }): Result<OpenedPart>;     // rule 173: a call's recording, for playback
  sealVaultFill(input: VaultFillInput): Result<{ sealed }>;                     // rule 143: a saved login sealed for a fill, the seal alone
  sealCard(input: { chain; id; version; contents: CardContents; now }): Result<{ envelope; id }>;          // card_code for one with its code
  openCard(input: { chain; id; version; seen; envelope }): Result<{ item: CardItem }>;                     // for the person to see it alone
  openCardLabels(input: { chain; id; version; seen; envelope }): Result<{ labels: CardLabels }>;           // rule 150: no number, no address
  cardAction(input: { chain; request: PaymentRequest; card; exp }): Result<{ action; id }>;                 // rule 154; signs none a handler takes
  ssoAction(input: { chain; request: SsoRequest; exp }): Result<{ action; id }>;                            // rule 293
  drop(): void;
}

class PlatformDevice {
  info(): { id; identity; identityKid; keys: { role; pk; kid }[] };
  genesis(input: { at; epochs }): Result<{ head }>;
  epochEntry(epoch: { scope; epoch; from }): TapeMap;
  deviceEntry(): TapeMap;                          // its id and keys, no `dev`
  signHead(members: TapeMap): Result<{ head }>;    // must list the device
  signChangeHead(input: { chain; statement; entry?; at }): Result<{ head }>;   // the head a device-change statement asks for
  prepare(type: DeviceSigned, members: TapeMap, role: KeyRole): Result<{ body; message }>;   // the platform signs `message`
  finish(input: { type; role; body; signature }): Result<{ signed }>;   // the platform's DER signature: s made low, checked, finished
  beginRotation(input: { chain; now; authority: "biometric" | "words"; words?; wrap?; newWords?; dropScopes?; dropEpochs? }): Result<{ rotation: Rotation; digest; statement: { body; message } | null }>;   // rule 340
  finishRotation(input: { rotation; chain; statement?: { body; signature } }): Result<{ head; wrap: Uint8Array | null; words: string | null; device: PlatformDevice }>;
  sealIntentKeys(input: { activationKey; intent }): Result<{ sealed }>;
  open(input: { chain; scope; ctx; envelope; authenticated: boolean }): Result<Opened>;
  seal(input: { chain; scope; ctx; plaintext; now }): Result<{ envelope }>;
  recovery(chain: BundleChain): { words: string; wrap: Uint8Array };
  deposit(input: { keyreleasePk; intent }): Result<{ deposit }>;
  logEntry(input: { chain; intent; at; now; pin?: LogHead & { signature } }): Result<{ envelope }>;
  sealVault(vaultPk: Uint8Array): Result<{ vault }>;   // what the phone keeps between launches
  signVaultHead(input: { chain; from; at }): Result<{ head }>;                  // rule 119: the head adding the vault to an older account
  sealVaultItem(input: { chain; id; version; contents: VaultItemContents; now }): Result<{ envelope; id }>;   // id null: a new record
  openVaultItem(input: { chain; kind; id; version; seen; envelope }): Result<{ item: VaultItem }>;          // seen: number | null
  openVaultLabels(input: { chain; kind; id; version; seen; envelope }): Result<{ labels: VaultLabels }>;    // rules 142, 195: no password, no note
  openRecordingPart(input: { chain; scope; call; part }): Result<OpenedPart>;     // rule 173: a call's recording, for playback
  sealVaultFill(input: VaultFillInput): Result<{ sealed }>;                     // rule 143: a saved login sealed for a fill, the seal alone
  sealCard(input: { chain; id; version; contents: CardContents; now }): Result<{ envelope; id }>;          // card_code for one with its code
  openCard(input: { chain; id; version; seen; envelope }): Result<{ item: CardItem }>;                     // for the person to see it alone
  openCardLabels(input: { chain; id; version; seen; envelope }): Result<{ labels: CardLabels }>;           // rule 150: no number, no address
  cardAction(input: { chain; request: PaymentRequest; card; exp }): Result<{ action; id }>;                 // rule 154: approve it with biometric
  ssoAction(input: { chain; request: SsoRequest; exp }): Result<{ action; id }>;                            // rule 293: approve it with biometric
  payWithCard(input: CardPayInput): Promise<Result<CardPaid>>;   // a phone's instance alone (rule 161): sent once off the JS thread, the answer rewritten
  drop(): void;
}

class Pairing {
  finish(input: { peer; now }): Result<{}>;                                  // expired, invalid_share; either ends it
  offerDevice(input: { label; keys: PlatformKey[] }): Result<{ box; entry }>; // the joiner: a new device id from the core
  offerDevDevice(input: { label }): Result<{ box; entry }>;                   // keys the core makes and keeps
  offerBrowser(input: { label; browser }): Result<{ box }>;                   // the WebCrypto session key's public half
  openOffer(input: { chain; box }): Result<{ label; device; browser }>;       // the approver
  transferDevice(input: { chain; head; device }): Result<{ box }>;            // the ARK sealed inside the core
  transferBrowser(input: { chain; grant }): Result<{ box }>;
  openTransfer(input: { box; heads?; expect? }): Result<JoinedPairing>;       // a device and its chain, or a browser's grant
  drop(): void;
}

class FillKey {
  get key(): Uint8Array;                           // the fill key object the box offers; a copy at each read
  get id(): Uint8Array;                            // what a fill and its context name
  get kid(): Uint8Array;
  get run(): string;
  get start(): string;
  openFill(input: { fill; field: "password" | "code"; origin; top; now; sealed }): Result<OpenedFill>;   // for the one call that types it
  drop(): void;                                    // when the task's fills end or the box stops
}

class RecordingPart {
  get part(): Uint8Array;                          // the part's id, which the call's record names it by
  seal(audio: Uint8Array): Result<{ segment; index }>;   // the next segment, 1 to 131072 bytes; store it after the header and those before
  drop(): void;                                    // when the call's stream stops: the part key is wiped
}

class KeyRelease {
  get signPk(): Uint8Array;                        // what device and Durable Object builds check receipts with; a copy at each read
  get signKid(): Uint8Array;                       // what a receipt's `by` names
  get recipientPk(): Uint8Array;                   // what device builds seal deposits to; a copy at each read
  get recipientKid(): Uint8Array;                  // what a deposit's header names
  // DepositInput: { chain; intent; parent?; cancelled: CancelRecord[]; now; deposit }, the Worker's own cancel records and clock.
  openDeposit(input: DepositInput): Result<VerifiedIntent & { deposit; scopes: ScopeEpoch[] }>;       // as it arrives
  redeem(input: DepositInput): Result<VerifiedIntent & { deposit; releasable: ScopeEpoch[] }>;      // what a release may carry
  release(input: DepositInput & { activationKey; seq; prev?; scopes; due }): Result<{ receipt; release }>;   // redeems again, keeps nothing
  drop(): void;
}
```

A handle works only with the instance that made it: a `BundleChain` passed to another instance's `Activation` throws. `ts/index.ts` has every
type in full. The backend's own steps around these (which requests need which check, nonce stores, budgets) are the backend API spec's; this
package does the crypto of each.

**What `sealToCurrent` seals waits.** It seals unauthenticated, to the scope's public key, what your Sylo can't seal authenticated yet: what
a routine produces for a scope its intent doesn't name, and what arrives before keys do. That waits in the Durable Object's own storage,
recorded there by id, and never reaches the backend or a device (backend API spec, rule 34; crypto objects spec, rule 62). No call opens
it as data: `Activation.open` and `DevDevice.open` require a record to be authenticated and give `not_authenticated`, and a device reads
unauthenticated only an Unlock Log entry. Once your Sylo holds the secret of the epoch it waits under (a device's intent names that epoch) and
of the current one, `Activation.sealWaiting` opens it inside the instance and seals it again, authenticated, under the current epoch, never
handing out the plaintext; your Sylo then reads the result with `open` and stores or sends it as any record. The instance can't tell what the
object recorded itself from an envelope anyone holding the bundle sealed to the same scope, so the Durable Object passes only what its own
storage holds.

**Platform devices** leave their signing keys to the phone's hardware: the core never holds them, and it checks every signature the
platform gives back under the key the device's entry lists before the object leaves it. The vault's opening asks the platform's vault key
to multiply a point the core blinded with a random `r` it keeps, and unblinds the answer itself: what passes through JavaScript is that
point and the x-coordinate of its product, never the shared secret or the ARK. Code running in JavaScript could still ask the vault key
about the vault's own sealing point, as it could ask the device's keys to sign; the blinding keeps the ARK off the normal path, not from it.

**Dev devices** keep their keys in a file in the clear, for the terminal client and tests. Their head entry says `dev`, so the one check that
refuses them is the chain's: an instance made for `production` refuses every chain that lists one, when it opens it and at every head it
extends it with, and every chain an instance holds came through that check.

## Tests

`pnpm test:wasm` runs `test/` in Node and in workerd: the API above on the release build, and every case of the crypto objects spec and of the
backend API spec's core operations on the test build, through the same dispatcher the native tests run (`crypto/vectors/tests/core.rs`).
`test/shared/platform.ts` runs a platform device with WebCrypto's P-256 keys standing in for the phone's hardware: signatures made outside
the core, a high s made low, another key's refused, the vault reopened in a new instance, recovery on a second phone and a dev device's
account handed over. `test/shared/flow.ts` runs the flows end to end: an account made by a dev device, a session's keys opened by an activation, a routine's
deposit released by the key-release Worker, recovery, and the log. `test/shared/vault.ts` runs the vault and the fill seal: a phone adding the
vault and writing and reading logins, the box's filler opening a login a phone sealed to its key, and what an instance keeps of a password
once the calls returned. `test/shared/memory.ts` and `test/shared/scan.ts` check what the memory
keeps; `test/shared/boundary.ts` what a caller's input can't reach, what ends an instance and what that leaves, the size cap and the room a
seal leaves, the environment and the test build's refusal; `test/node/addresses.test.ts`, with a module built by hand, addresses past 2 GiB;
`test/workers/global-scope.test.ts`, with a Worker of its own, that an instance can't be made at a Worker's global scope. They load both
builds from `dist/wasm/`, so run `pnpm build:wasm` first.
