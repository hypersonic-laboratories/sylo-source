# The main chat reads the person's journal and chats on a turn they started, and a to-do changed in Tasks reaches the journal

- **PR:** #2555
- **Rules:** 37 and 237 (amended in place; no new rule number, op, code or frame, no capability, no client protocol minor; deep-gated)

The gate of the person's chats and journal (rule 237) was `limited`, which is also true of a turn that only has outside words in its view from earlier turns (a tracked reply, a record or summary of a turn that read outside content, a task's note). In the main chat, where task results and long-lived history land, that made every turn closed after one outside thing, and the person's own question about their journal was refused.

From this change a turn reads the chats and the journal when it is the person's own live turn, it has read nothing from outside itself (a page, a mail, a feed, a file, something a program fetched, a task's result it took in, a tap on an offer of such work, a store item that rests on outside words), and, when outside words replay in its view, it answers words they typed or dictated (`theirWords`, the reader rule 169 names). A replay with no words of their own (a tap, a card's answer, an import) stays closed. The turn stays limited work for everything else: what it may send, share, pay, run on a computer or write to a connected app is unchanged (rule 37). A refusal is logged as `history.refused` with `by` one of `not_own`, `read` or `replay_no_words`, and its hint says the person can ask again in a new message.

A tick, a put-back or a rename of a to-do made on a device is written to the Journal when it lands (rule 1046 of the client protocol): one kept item for each to-do and day in fixed words, resting on the to-do's own source (fail closed where it is unknown), at most ten to-dos a day.
