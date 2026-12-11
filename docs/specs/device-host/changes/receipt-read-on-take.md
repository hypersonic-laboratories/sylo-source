# Read means Claude Code took the words in, not that it answered

- **PR:** #pending
- **Rules:** none claimed, no capability, no frame or value change. The `receipt` values (`sent`, `delivered`, `read`) and the `data_blocks` frame keep their shape.

The host marks the person's own words `read` as soon as the transcript shows Claude Code took them in: a `user` record of an idle session, or the `attachment` record that hands a message queued behind a running turn to the run. It no longer waits for an assistant block after them. A `queue-operation` enqueue (a busy session holding the message) stays `delivered`, and rises to `read` under its own `id` in the batch that carries its attachment (the two carry the same words, and the send key is tagged on the first only, so the words pair them).

- An idle session's send: `read` in the first batch that holds the record, about the time of the file event, not after the first assistant record (model time, 2 to 4 s on Opus).
- Wire values are unchanged. An older app simply shows Read sooner. Nothing is read from the transcript that was not read before.
- In the app, a send's pending row says "Delivered" once the host's answer to the send is `written`, and "Sending" only before that or when the answer is lost. The word is held in memory only, and the landed block's receipt replaces it.
