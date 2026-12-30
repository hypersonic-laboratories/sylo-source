# Groups: the member entry, a group's key set, its name, and its alerts

- **PR:** (this PR)
- **Rules:** new rules 384 (the member entry), 385 (checking a group's log), 386 (a group's key set), 387 (a group's name, and the names its members
  give themselves) and 388 (a message and an alert in a group), claimed in #498. Rules 377, 378, 379, 381 and 382 amended in place, and the tags
  table, the Operations, Errors, Extension points, Security considerations and Vectors sections. Three new codes: `not_allowed`, `group_full`,
  `wrong_name`. Three new tags: `sylo/v1/group-name`, `sylo/v1/member-name` and `sylo/v1/group-join`. Text only
- **Deep-gated:** yes

A group is a chat of up to 20 people (the chats spec, 1.1). Its messages, removals, card entries and alerts are change `talk`'s. This change adds
what a group needs beside them: a signed record of who is in it, a key set for more than two that can leave someone out and hand someone what
they missed, a name the servers can't read, and alerts a phone can check against its own list of a group's people.

**One log, two kinds of entry.** Card entries and member entries share one numbering, each naming the one before, so the chat's object can't
reorder a join against a card, or a removal against a key set.

**Who is in is the log's, and who a member is, the inviting admin's.** An admin invites only their own contact, and names that contact's first id
from their own pin. For the others that first id is all there is: they hold the invited person's card entries to it as if they had given it
themselves (rule 385, step 4). The reader's own invite was signed by an admin it holds to its own pin, over the chain of every entry before.

**The two notes change `talk` left for groups** (its "For groups, later"):
- **A lock-out leaves the member out only on a signed line statement.** A group's key set names, in `out`, the statement on which each person is
  left out. The chat's object relays the statements, which the person's line signed, and every device checks them itself (the chats spec, rule
  44). The object's unsigned word that a lock-out happened only makes it refuse messages for a moment.
- **Someone who comes back gets only what they missed, from their newest invite on.** `missed` hands on old epochs, and the chats spec's rule 45 says
  which: those whose set names an entry at or after the person's newest invite, that had no box for them. An `invite` makes a set due that isn't
  sealed to the one invited, so every message after the invite is under such an epoch, and a joiner opens exactly what came from their invite
  on. The core checks the form; the object and every device check the people and the epochs against the log.

**The name is hidden under a salt.** A `make` or `rename` holds a salted hash, and each key set carries the name sealed under its own secret. An
invite carries it sealed to the one invited, so they see it before they join, and can check it against the hash. A short name can't be guessed
from the hash, since the salt is sealed too.

**A member's own name** (rule 387). Each member gives a name for the group in their `join` (the maker in `make`), and changes it later with a
`name` entry. A kind of its own, not a member of the card entry: a card entry changes only with a card, can be brought by someone else, and may
carry the account's last card again only in rule 381's two cases; a name changes by its person alone, with no new key. The log holds only a
salted hash (`me`); the name itself is sealed:
- in `make`, under epoch 1, whose set comes in the same request; in `name`, under the group's newest secret;
- in `join`, under the invite's **join key**, a hash of the invite and the secret of its epoch. Every member who held that secret works it out,
  and the admin hands it to the one invited in the invite's box. So a joiner, who holds none of the group's secrets yet, still seals their name
  to the group, and the object can't open it;
- in every key set, beside the group's name, for each member the set is sealed to. So the first set that takes a new member in gives them every
  current name, each checked against its hash.

That was the simplest that holds: one sealed list in each set, which a maker copies forward, rather than a box for each member in every entry.
A maker that lacks one name leaves it out, and the member shows with no name until a set that has it. Devices show a member who isn't a contact
by this name, marked as their own word, and a contact always by the name the person knows them by (the chats spec, rule 48).

## What the code PRs must add

- **PR 18, the core:** `make_member_entry` and `verify_group_log`, which is `verify_card_entries` with member entries, the group's `first` from
  invites, and `group` among what it gives (with each member's vouched `first` and newest name entry, and each invite's `at`, so the next check
  goes on from it); `check_key_set` and `open_key_set` for `out`, `missed` and `name`; `seal_group_name` and
  `open_group_name`, `seal_member_name`, `open_member_name` and `join_key`; `mentions` in `seal_chat_message` and `open_chat_message`; `open_alert`
  with `groups`; `seal_alert_keys` with `groups`. The module's size budget (`crypto/wasm/test/node/budget.test.ts`) rises with a reason.
- **PR 20, the chat's object:** it runs `verify_group_log` with what each own object told it, and `check_key_set`, and checks a group's set
  against the log and the line notes itself (the chats spec, rule 45), which the core can't. It relays line notes only after `verify_person`
  passes them from the last statement the log carries.
- **PR 22, the app's engine:** joining and declining, leaving, taking out with the set in the same request, the last admin's hand-on, the line notes
  and `out`, `missed` from the newest invite on, the names checked against the log, a member's own name in `join`, `make` and `name`, and copied
  forward in every set.
- **PR 24, alerts:** the alert keys with `groups`, written anew when a group's name or people change, and the extension's check of rule 388.
  When the item would pass 393216 bytes it leaves out the members of the groups least recently active first; those draw "New message".

## Vectors

In a file of their own, `crypto-objects-groups/v1.vectors.json` (spec name `crypto-objects-groups`), written by `crypto/vectorgen/crypto_objects.py`
with PR 18. One existing case changes: `decode-key-set-group` in the talk file gains the `name` a group's set now holds, and still decodes. They
must cover:
- `make_member_entry` and `decode_object` of `chat-member`: each `kind` with exactly its members; `first`, `named` and `box` where they don't belong
  and missing where they do (`invalid_object`); at and over 8192 bytes.
- `verify_group_log`: a group begun right; begun without its card entry, with its `make` elsewhere, and by another account (`entry_broken`); each
  `kind` by each kind of signer, at the log before it (`not_allowed` where the table says); an invite at 19 and 20 (`group_full`); an invite
  without its `brought` entry, and one of an account whose card is in the log already; a card entry of someone neither invited nor a member
  (`wrong_chat`); an invite whose first id isn't the reader's pin, and card entries after an invite on another line (`contact_mismatch`); a member
  with no pin whose card counts by the invite's first id; someone invited again, whose earlier line counts as one they had before; every admin
  gone, then each admin's kind (`not_allowed`); a `remove` of an invited account that hadn't joined; an invite ended by a member entry whose `at` is
  30 days past it, then a `join` of it (`not_allowed`) and a new invite of the same account; a card entry whose `at` is 31 days past an open
  invite, which ends nothing; an `own` entry beginning a new line with no newer
  invite (`contact_mismatch`), and after `remove` and an invite that names its first id; and what `group` gives after each.
- `check_key_set` and `open_key_set` for a group: `out` and `missed` in and out of order, repeated, over 128 (`invalid_object`); `missed` that
  opens, under another epoch's `check` (`key_mismatch`); a set over 196608 bytes; `out`, `missed` and `name` in a direct chat's set
  (`invalid_object`).
- `seal_group_name` and `open_group_name`: in a set and in an invite; another salt, another `n`, a name of 65 code points and of 257 bytes
  (`wrong_name`, `invalid_object`); an envelope of another context.
- `join_key`, `seal_member_name` and `open_member_name`: a joiner's name under the join key, a maker's under epoch 1, a later `name` under its
  epoch; another account or entry number in the context; a hash of another salt or name (`wrong_name`); a set's `people` with a stale name, one
  of an account not in `to`, out of order and repeated (`wrong_name`, `invalid_object`); a set that leaves one out (taken).
- `seal_chat_message` and `open_chat_message` with `mentions`: 1 and 19; the sender among them, repeated, out of order (`invalid_object`); in a
  direct chat (`invalid_object`).
- `open_alert` for a group: a good one, by a sender among `people` and by one only among the group's members; a group not in the item, a sender or
  a receiver not among its members (`wrong_chat`); a group with empty `members` (`wrong_chat`, so "New message"). `seal_alert_keys` with 50
  groups of 20, and with 51 (`too_large`); and at the edge, 1000 people and 50 groups of 20 with the longest names, which pass 393216 bytes
  (`too_large`). That the item the app writes then fits, once it leaves out the members of the groups least recently active first, keeping
  their names, is a test of the core's (`crypto/core/src/group_tests.rs`): as a case it would add some 3 MB to the file.

## What building the core settled (PR 18)

- `verify_group_log` takes no `me`: nothing in rule 385 read it, and the reader's own line is among `first` as any other.
- A maker's line that doesn't fit one entry begins with a run of `more`, and `make` follows the run: "entry 2" is the entry after it.
- An invite that is the last entry given, whose card hasn't come, is `entry_broken`, as a run with no end is; so is a log with no `make`.
- An invite is held to every line the reader gives for that account, not the last alone: an earlier invite may name a line the account had
  before, and step 7 holds the line it has now.
- `group` gives each member's `first` and newest name entry, and each invite's `at`: the next check can't go on without them.
- A group's set: `out` holds 1 to 128, as `missed` does; a secret missed is for an account in `to`, of an epoch below the set's. Its limit of
  196608 bytes is the check's and the opening's, which know the chat; `decode_object` keeps rule 378's 16384.
- `seal_alert_keys` refuses a payload past 393216 bytes (`too_large`), and a member with keys who is among `people` (`invalid_object`).
- A padded payload (a set's names, an own name, an invite's box) is the canonical CBOR of its map, then zero bytes to its size; the opener
  refuses a byte after the map that isn't zero. A `pad` member couldn't reach every name length, as a byte string's head grows at 24 and 256.
- Someone invited again on a line started over comes with a `brought` card entry of that line from number 0, as a first invite does (rule
  385, step 5): without it the log at the invite held a line nobody had yet, and checked for no one.
- In a group the line the log vouches for governs: a reader who knows a newer line of a member checks the log on the one it holds, when
  that one is among the lines it gives (rule 385, step 6).
- A set's names are opened from the set itself, so only names of its own `to` count; its maker refuses to seal another's. A group's set is to
  at most 20, and nobody is in its `to` and its `out` at once; `out`'s `n` is from 0.
- `verify_card_entries` refuses a group's name (`wrong_chat`): a group's log has rules it doesn't hold.
- When step 6 leaves out a newer line the reader knows, the log's line is one its owner left: the log may hold no line the reader lists after
  it, and nothing past the reader's `held` on it, no statement and no card (`contact_mismatch`). Whoever keeps a key of a left line's frozen
  trusted set can't go on with it, or bring the account back onto it.
- In a group an `own` entry never begins a new line: a re-invite on a line started over brings that line's card (the chats spec, rules 39
  and 40).
- That left line is frozen at the further of `held` and where it reached in the log the reader kept: only the call's own entries may not carry
  it on. A device whose pin moves to a new line keeps the old one among its known lines at the statement its kept log reached (the chats spec,
  rule 49), so an admin whose old pin was behind the log can still check it and invite the member back.


## What building the alerts settled (PR 24)

- Rule 388 gains `make_group_alert`: the body once and every receiver's part in one call, its words cut until each part makes an alert of rule
  382's size with that body. `make_alert` makes a whole alert, its own body inside, so a group's send that took one receiver's body left every
  other part naming a body that wasn't sent: only the first receiver's alert opened. A direct chat's alert is unchanged. Cases
  `make-group-alert-*` (good, long, stepped over, alone, direct, sender, twice, twenty, no room) and `open-alert-group-parts-*` in the groups file.
