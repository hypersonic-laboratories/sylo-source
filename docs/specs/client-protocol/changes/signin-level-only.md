# At Transcendence the level alone decides whether a device signs in by itself

- **PR:** #2714
- **Rules:** 593 amended in place (the device lease paragraph is replaced by "the level alone decides"); no new rule number, no new frame member or word, no capability. Client minors stay at 1.273.
- **Deep-gated:** yes

A device no longer needs a lease (the person's own biometric check on that device, kept for 24 hours, 7 days or 30 days, bound to the level's `version`) to answer a sign-in request by itself. At `transcendence` with `actsFirst`, on a build that is not a store build, with every other condition of rule 593 (exact origin, never-fill sites, the form's frame and its page being one site, the caps, the request's age, the run held by the device's chat), `byItselfChoice` returns the login or seed. At any other level, the older wording or a store build it returns `{ final: false, why: "level" }` and the card asks. The re-seal of an answer made by itself is held to the same level word and to nothing else.

What is gone: the lease and everything that offered or showed it (the Permissions row, the main chat's heads-up, the desktop notice, the card's "Turn on and sign in", the device's signing and checking of a lease). The web key page's unlock still bounds when it acts (its lock ends it at once). A lease note an earlier build left in a device's store is left in place and never read.

What stays: `no_lease` among the fixed words of `signin_hold` (a device built before this change still says it, and the edge still reads it), the caps, the audit event and the receipt. Nothing is added to the wire, so there is no capability and the client minors stay at 1.273.

Explicitly weakened: the lease was a device's defence against a server that lies about the level (the `autonomy` frame is not signed by the device that set it). With it gone, a compromised edge that claims `transcendence` can have a device seal an exact-origin login to a box key. The exact-origin rule, the never-fill sites, the frame check, the seal to a run-checked key, the caps, the audit event and the receipt all still hold. A level signed by the device that set it and checked by every device is the follow-on.

Vectors: `v1.vectors.json` gains by-itself cases: Transcendence with no lease answers; Proactive says `level`.
