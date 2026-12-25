# A device holds each contact pin against the furthest one it has met

- **PR:** (this PR)
- **Rules:** the Security considerations, a new entry "An older pin"; no rule, operation, code or vector changes

A full device reads the contact pins from the person's own records, and a backend can serve an older version of one. From a pin older than a contact's
lock-out, the walk of rule 350 takes a handoff signed by the very signer the contact replaced, and with one statement more than the true line the pin
signed of it passed rule 349's step 6 at the person's Sylo, against the true one. The entry says what a device does about it, which is in its own storage
and changes no object and no check: it notes the furthest pin it has met, and signs none before it has read which pins the person's Sylo holds. What is
left is a device that has met no further pin, or only ones that its own rotation ended, while the Sylo holds none either. The people spec's 1.14 says the
same for links (its rules 35 and 51).
