# Requests and questions from a contact: cards, their buttons, and why the `peers` secret is asked for

- **PR:** #6305
- **Rules:** 1170 to 1175 (new); rules 102, 103, 253, 348, 877, 878, 1113 and 1115 and the tables of `session`, `intent_request`, `todos`, `reminders` and the error `device_required` amended in place; a paragraph in the Security considerations; new capability `requests`, no new minor. Text only
- **Deep-gated:** yes (a device releases the `peers` secret for two reasons, and a peer's words reach a client)

Multiplayer phase 2, step 2a (the people spec, [`../../people/v1.md`](../../people/v1.md), version 1.8, rules 64 to 73). One person's Sylo
can now carry a request or a question to a contact, and the answer back. Another person's words start no turn: they sit on a card.

**Why the secret is asked for (rule 1170).** Sealing and opening both need the `peers` secret, which only a phone releases. One clock of ten
minutes served both, so opening a card would have kept the reply to it waiting. `intent_request` now takes the scope `peers` with the reason
`send` or `open`, the `session` that answers says which, and a phone bounds each by itself: at once for the newest tap or message made on
it, at most 10 times an hour, and otherwise once in ten minutes. The two requests may be open together, each closed by its own reason. A
release to send starts no opening pass.

**The card (rule 1171).** `request_card` is a frame of its own and not a message: nothing of a transcript changes, and what replays a
transcript to a model never meets one. `after` says which message it stands below. An answer's words come in `request_answer`, since two
long texts could pass the longest frame.

**The buttons (rule 1172).** `request_act` is answered by `request_result`. Remind me, Add to To Do, Reply and Not now run in code, close
the card in one step, and keep the answer until a phone releases the secret. All but Reply work even where no answer can be sent; Reply is
then refused before anything is written. The sender takes an item back with the same frame.

**A to-do or a reminder (rule 1173)** made from a card holds the fixed words `A contact's request` and the record's id, never the words.

**Reading again, and a report (rule 1174).** The newest 50 cards come after the sync, and older ones by page. A server that
started again may send that newest page once more, unasked, when the keys come: a reminder that fired meanwhile leaves its card's link out of
date on a phone that stayed connected. A device drops a card that is missing from the span the newest page covers, as its record is gone, and
never one older than that page. A device reads the signed items a report carries.

**A contact whose row went away (rule 1113).** `contacts_set` `remove` takes `forget`, which deletes the records and the cards from and to
that account.

**In `CAPS` with its code.** As with `contacts`, this text landed alone first and the name stayed out of `CAPS`: every named capability is
advertised, so a build made between the text and its code would have said `requests` with no code for its frames. The app's cards are the last
of that code, and add the name with its lowering. A connection that says it without `contacts` is lowered as one that says neither.
`MAX_HELLO_CAPS` is 160 and the names are fewer, so a `hello` still holds them.

**Apps without it.** They are sent none of these frames, and a card can't be told to them at all, so their person sees only the alert's
fixed words until the app is updated. A to-do or a reminder made from a card reads `A contact's request` there. Their release of `peers` is
an open release, at most once in ten minutes, and what waits to be sent goes with it.

**Lab and default:** every account runs the one loop, and nothing here differs between them. `production` refuses the route (the people
spec, rule 36), so no card is ever made there.

**Vectors** (with the code): each frame read and written, `request_card` in every state and each way; one with `answer` and no `answered`,
with both `did` and `long`, with `text` on `other`; a text of 59991 bytes that is all quotation marks; `request_act` of each act, with a
member of another act, and with none; `request_result` with each code; `intent_request` of `peers` open for both reasons, and a `session` of
one closing that one alone; `session` with a `reason` and a sub-intent of another scope (`invalid_frame`); `intent_request` of `peers` with
`use` and of `files` with `open`; `contacts_set` with `forget` on an `add` and on `blocked`; every frame refused or not sent on a connection
without the capability; `todos` and `reminders` lowered without `request`; and a companion's three frames (`device_required`).
