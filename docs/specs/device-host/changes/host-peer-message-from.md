# A message another session sent is drawn under its sender, not dropped

- **PR:** #3354
- **Rules:** rule 13's block (the data-plane block of client protocol rule 1086) gains an optional `from`; no new rule number, op or code, and no client protocol minor or capability; the edge takes the member from the host's next release, so the edge is deployed first

A user record that the program wraps as another session's message (`<cross-session-message from="…" from-name="…">…</cross-session-message>`, a desktop transcript writing its tags with a backslash and "Another Claude session sent a message:" before it) was an `envelope` block, which no view draws. The host now makes it a `text` block of role `user` whose `text` is the words inside the wrapper and whose `from` is the sender's display name: `from-name`, else `from` without its `sylo:` prefix, else `another session`, one line of at most 120 code points. The edge takes `from` on a `text` block only as a string of that kind and size.

- **Never the person's, never your Sylo's.** A block with `from` carries no `by` and no `key`; a view draws it as its own item, "From <name>" over a muted bubble on the program's side. The wrapper is read only at the start of the record's words, and a message with no wrapper stays an `envelope` block (the words a send key names are still drawn by `by`, as change `host-words-by-person` has it).
