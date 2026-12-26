# Chats between people: the talk card, the notification and evidence

- **PR:** (this PR)
- **Rules:** new rules 236 (`put_talk_card`), 237 (the talk card in the person record), 238 (the `chat` notification), 239 (what a person's object
  asks) and 240 (evidence from a chat), claimed in #498. Rules 85, 105, 108, 109, 111, 121, 122, 189, 190, 204, 207 and 208 amended in place, and the
  Routes, Errors, Security considerations and Vectors sections. No new error code: `card_refused` gets the details `card_taken`, `not_next` and
  `closed`. The header stays as it is. Text only
- **Deep-gated:** yes (a key contacts seal to is served, and the edge's own read names a person's contacts)

The backend's part of the chats spec ([`../../chats/v1.md`](../../chats/v1.md)). It never holds a chat or a message. It keeps the card that says what
a person's chats are sealed to, serves it to whoever may read the person record already, sends one kind of notification it can't open, and takes a
chat's messages as evidence with the reporter's okay.

**One card for each number.** Two phones of one person may make keys at the same time. The first card with a number is kept and the other phone is
told `card_taken`, so everyone seals to one key. The 20 cards a day count under the identity the account has now, so whoever held the replaced root
key can't use up what the person needs after a lock-out.

**It is served while a Sylo lives at home too.** A card that vanished then would tell every contact where the Sylo lives. The home spec's rule 79
pauses the chats instead, and the other person is told no reason.

**Evidence carries the cards, not the chat's log.** The backend has the account's line, so it checks a card against that itself. A log can be longer
than a report may be, and a made-up log would prove nothing.

**Closed on `production`,** and on a standalone deployment, which is held as `production` is (rule 228). `put_talk_card` is refused there, so nobody has
a card before chats open.

**The notification.** `kind` is `chat`, and beside it only the sealed alert, always of one size. An app that didn't say it opens these gets none.
There is no collapse key: Apple would draw the last one alone, with words the others needed. On `production` the ask is refused, so nothing is sent.

**The purge** takes the cards. The edge's wipe first has the person's object tell each chat, and isn't done until each answered, so no chat goes on as
if the person were there.

**What the edge's key gains.** With it one could already read any account's blocks and standing. Now also its contacts.

**Order.** The backend goes out before the edge and the app that ask. The relay's rule 161 stays as it is: a home account asks for no `chat`
notification in this version.

**Evidence, as built.** Rule 240 is built in a later PR with no new rule number: its "as built" list says the readings it took, among them that a card
of a third account, one twice or one no message names is refused with the rest, and that `rotated` goes by the account's records rather than an opened
chain. `get_evidence` answers a chat's entries as `chat` in place of `items`, and the review page draws them.

**Migration:** one table for talk cards, `0054_talk_cards.sql`, and one column for a push token's `chats`, `0055_push_chats.sql`; for rule 240, one
table for a chat's messages in a report, `0056_chat_evidence.sql`.
