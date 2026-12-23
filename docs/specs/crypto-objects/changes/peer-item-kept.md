# Sealing a peer item gives the signed item too

- **PR:** #6322
- **Rules:** none amended. Rule 352's operation `seal_peer_item` gives `item`, the signed item's bytes (rule 351), beside `envelope`: the operations table alone.

The people spec has a sender keep each item as it was signed (its rules 66 and 68), and the operation gave only the envelope, which the sender can't open.

- **No operation seals a signed item again.** An item sealed again to a newer card of the receiver's (rule 355; the people spec's rule 42) is made by `seal_peer_item` from the same members, with every check it has. Ed25519 is deterministic (RFC 8032), so under the same epoch the signed item is the same bytes. Once the sender's own newest card is of another epoch it is signed anew under that one, as rule 354 says, and the older signed item is not sent.
- **The body** of a kept item is read from the item, as rule 359's caller reads it.
- **Vectors:** the four `seal_peer_item` cases that pass have `item` in what they expect. No input, envelope or refusal changes.
