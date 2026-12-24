# Opening a peer item gives the signed item too

- **PR:** (this PR)
- **Rules:** rule 353's result, and the operations table: `open_peer_item` gives `item`, the signed item's bytes (rule 351), beside `body`. No check changes.

The people spec has a receiver keep each request, question and answer as its sender signed it (its rules 49 and 68), so that a report of it can be checked.
The operation decoded those bytes and gave only what they say.

- **`item` is what the envelope held**, byte for byte, and comes only from an item that passed every step of rule 353.
- **Vectors:** the `open_peer_item` cases that pass have `item` in what they expect. No input and no refusal changes.
