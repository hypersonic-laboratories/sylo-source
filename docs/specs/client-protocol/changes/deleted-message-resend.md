# A message deleted on another device never comes back from a resend

- **PR:** (this PR)
- **Rules:** 18, 646 and 648 amended in place; no new rule number, no wire change, no capability, no minor

The server kept a message's `clientMessageId` only while the message was in the transcript. A message the server stored whose `ack` was lost, and
which the person then deleted on another device, was stored again as a new message when its device resent it under the same id (after a
reconnect, or from the outbox an app keeps across a launch, rule 19), and the device could not tell, since the `message_deleted` it read named
only a `seq` it never learned. The server now keeps a person's deleted message's `clientMessageId` with its deletion, for as long as the deletion
is kept, and answers a resend under it as a repeat: an `ack` with the `seq` the message had and the deletion's `at`, nothing stored, and, on a
connection of minor 52 or more, the deletion's `message_deleted` again right after, so the device drops what it held for the message. The id is
a random one the client made and holds no content; it stays in the person's own object and is wiped with the account. The deletion's record
kept apart (rule 66) does not carry it, so a server that rebuilds its transcript from the history read back keeps no such ids.

Nothing about the frames changes.
