# A device a rotation removed erases at once, and never mistakes its own rotation for a removal

- **PR:** (this PR)
- **Rules:** rule 343 amended in place; no new rule number, object, operation or code; the vectors are unchanged
- **Deep-gated:** yes

Rule 343's "Removed devices" said such a device tells the person and pairs again. As built in the app, it also erases the old ARK, its keys and what it kept of the account at once, without asking, and offers pairing only once the erase finished (the client protocol spec's rule 258 says how it tells the person). The old ARK opens nothing written after the rotation, so keeping it serves nothing.

A device tells the two cases apart from the rotation head alone. The head lists exactly one entry, written afresh by the device that signs it, with that device's own keys (rule 336). So a chain that moved to another identity and whose one entry carries one of this device's keys is this device's own rotation, whatever became of the record it kept while making it; it is never read as a removal, and nothing is erased for it. This binds the device, not a verifier.
