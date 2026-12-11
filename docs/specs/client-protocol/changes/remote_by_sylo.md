# The lines your Sylo sent a session are marked as its own

- **PR:** #2427
- **Rules:** 844 amended in place (`remote_lines`); commands spec rule 174 (`sylo remote send`, `start` and `resume`); capability `remote_by_sylo` (`CAPS`), no new minor and no new rule number; deep-gated

A `remote_lines` may carry `bySylo`, an array of `{ at, from? }`: `at` is the index into `lines` of a `you said:` line whose words your Sylo gave the session, and `from`, when there is one, is the `WorkSource` (rules 1029 to 1032) of the work that asked, so a device can open it.
Each index is named once and the array is in order; `bySylo` is left out when no line is marked.
The server decides which lines to mark and no client or host does: the words the person's own `sylo remote send`, `start` and `resume` gave a session are kept sealed at the server, and the line the host writes for them is marked the first time any read shows it.
Words the person typed in a device's `remote_send`, on the computer or at the session's terminal are never marked, nor is a line a read had already shown before the words were sent.
A connection that does not say `remote_by_sylo` is sent a `remote_lines` without `bySylo`, and reads those lines as the person's, as it did.
`from` is content, sent only to the person's own connections and never logged (`work-source.ts`).
