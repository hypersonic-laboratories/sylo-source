# A call's recording in parts of 2 minutes, and a new activation after the idle tail

- **PR:** (this PR)
- **Rules:** 712 and 46 amended in place (no new rule number, frame, member or capability)

Rule 712: a recording's part runs 2 minutes at most and the next starts where it ends, with no gap and so no `gap` line (crypto objects spec, change
`recording-parts-cut`). `parts` still holds 16 at most: 8 for the longest call, and the rest for stretches after a lost stream. A longer part kept from before is cut once the
conversation's key is next held, and the call's record, at its next version, names the parts it became in its place.

Rule 46: once the server dropped its keys at the idle tail (rule 49) it may also replace the crypto instance a large call grew, whose activation goes with
it, as with a restart. What a client does is what rules 47 and 49 already say: it signs for the key of the `welcome` or `rekey` it was sent last, and a
session signed for the activation before is answered with a `rekey`.
