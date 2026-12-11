# A reply being written can be taken back before it is committed

- **PR:** #3121
- **Rules:** 22 and 39.5 amended in place; capability `delta_replace` (`CAPS`), no new minor and no new rule number

A reply streams as `delta` frames that only append, and the `message` frame commits it. A server that checks a reply before it commits it (the lab loop's claim check on a reply that says it did something) had to hold the whole reply back until the check ruled, because words already streamed could not be taken back. With the capability `delta_replace` a `delta` may carry one more optional member, `replace: true`:

- `text` replaces everything the deltas of that `messageId` built, instead of appending to it. It is the code path a cut stream's catch-up after a reconnect already takes.
- `text` may be empty only with `replace`: the reply is taken back, and the message is not shown until its next `delta`, which starts it again in the same place. An append is never empty, and a message is still never committed empty.
- A server sends `replace` only to a connection that said the capability, at most once for a message in a turn, and only before that message's `message` frame; the `message` frame still ends the message and replaces what the deltas built.
- It cannot be lowered to an append. A connection without the capability is sent no `delta` of a message that may be taken back, and no catch-up `delta` of one in a sync (rule 39.5): it gets the committed `message` only, as it did before. `CAP_LOWERINGS` holds a lowering that refuses the frame (`unknown_frame`), so a `replace` that reached the encoder for such a connection is never written.

Nothing here is a new kind of words: it changes what a screen shows of a reply that is not yet committed. A taken-back reply is never committed, stored, pushed or listed.
