# Core memory follows the notes: a first fill, and forgets and corrections that carry over

- **PR:** #4559
- **Rules:** none added; 245 amended in place; no command, flag, error code or wire change; the client protocol's rule 372 is amended beside it (change `core_memory_notes`); lab only, as rule 245 is; deep-gated (the person's notes reach a prompt)

Rule 245's lists were written by `sylo memory write` and by the review alone. Two more writers now, neither a command:

- **A first fill.** Once for a person whose lists are both empty, one background call picks from their own kept notes what belongs in each list. Adds only, each resting on notes it was shown, read by the same checks as any write (`not_allowed`'s reasons hold: Remember off, a topic left out, a secret's shape, an order). `sylo memory show` then shows what it wrote like any entry.
- **The notes.** `sylo note remove` and `sylo note edit` in a turn the person's own message started, and their own edit or removal on a device, take what core memory says of the same fact out in the same step. What `sylo memory write` adds in a turn is kept as resting on the message the turn answers, so a note kept from the same message takes the entry with it when the person forgets it. A turn need no longer remove the entry by hand after forgetting a fact, though `sylo memory write --remove` still does it for an entry worded far from its note.

Nothing the commands answer changes.
