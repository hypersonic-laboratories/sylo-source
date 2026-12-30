//! The core's own version: what a device reports with its registration (backend API spec, rule 24), so that a device about to write what an
//! older core refuses can first see whether every other device of the account can follow it.

/// The version of what this core verifies, a whole number from 1 that only goes up. It goes up by one in the change that teaches the core
/// something a verifier must know before another device may write it: a critical extension, an object type or a statement in a head. A core
/// that predates the number reports none. It names no build, says nothing about the person, and holds no key: every core of one version
/// answers it alike.
///
/// 2: the crypto objects spec's change `rotate` (rules 330 to 343): `!rotate` on a head, trust and rotate statements, and what they guard.
///
/// 3: its change `peers` (rules 344 to 358): the scope `peers`, the peer card, the peer item, the contact pin and the line's statements.
/// A device publishes its account's first line statement only once every full device the last head lists reports this number or above
/// (rule 357): a core below it can make no line statement, and so none of the heads a line holds to one.
///
/// 4: its change `server` (rules 363 to 369): `!server` on a head and on a pairing offer, the server proof and its check, the pinned
/// instance's kept record, proven activations and their mark. An app shows the way to a person's own server only on a core that reports this
/// number or above, as an older one has none of its operations.
///
/// 5: its change `talk` (rules 371 to 383): the talk keys and card, a chat's key sets, messages, removals and card entries, the alert, and the
/// next talk keys a rotation makes. An app opens a chat, and adds the first `talk-box` epoch, only on a core that reports this number or above.
/// It asks nothing of the account's other devices: an older core keeps an epoch entry of that name and uses it for nothing (rule 64).
///
/// 6: its change `groups` (rules 384 to 388): the member entry and the check of a group's log, a group's key set with `out`, `missed` and its
/// names, the names sealed in an invite and an entry, mentions, and a group's alerts. An app lists groups (`kinds=group`, the chats spec's rule
/// 53) only on a core that reports this number or above: an older one checks no group's log.
///
/// 7: its change `web-talk` (rules 389 to 391): the talk wrap, a web device's talk handle from the talk secret alone and that secret sealed at
/// rest under the purpose `talk`, a talk card's `head`, and the check that the card is owed a turn. An app posts talk wraps and turns the card
/// only on a core that reports this number or above, and a key page holds chats only on one. It asks nothing of the account's other devices: an
/// older core ignores `head` (rule 93) and never reads a talk wrap, and the next device of this number turns a card an older one didn't.
pub const CORE_VERSION: u32 = 7;
