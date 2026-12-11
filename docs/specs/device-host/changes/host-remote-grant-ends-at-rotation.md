# A Remote grant ends at a rotation of the account's root key

- **PR:** (this PR)
- **Rules:** 122 amended in place (no new rule number, no frame, no capability); with the crypto objects spec's change `rotate-at-home`; deep-gated

Rule 122 has a host keep the newest Remote grant that verified, and stay on by it. A grant names the bundle head it was signed under and the key that signed it, and the core takes a key the chain listed at that head. A rotation (the crypto objects spec, rules 336 to 343) removes every device but one and ends every computer link, yet a grant signed before it still verified afterwards: its head and its key are still in the chain, at their old places. A grant a stolen device signed would have kept Remote on at the person's computer through the rotation that locked that device out, and on again after the computer was paired and linked anew, since the server relays the newest grant it holds and decides nothing.

So, on the host: a grant that verifies is taken only when the head it names is the chain's newest rotation head or one after it, on the chain the host itself verified from the genesis. One named under an earlier head is refused `before_rotation`, and changes nothing. A host that keeps a grant checks it again whenever the window gives it the account's chain: when the kept grant is now `before_rotation`, the host keeps it as off, with its `seq`, so Remote is off at once and no grant of that `seq` or below turns it on again. Only that answer ends a kept grant: a chain the host doesn't have, or one that doesn't reach the grant's head yet, ends nothing.

Remote goes on again with a grant of a higher `seq` signed after the rotation, which the kept device makes when the person turns Remote on. The server's part is unchanged: it relays, and the newest grant it holds may be one the host now refuses.
