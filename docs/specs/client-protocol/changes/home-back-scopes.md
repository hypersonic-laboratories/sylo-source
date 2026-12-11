# A move back puts every scope back under an intent naming it

- **PR:** #2698
- **Rules:** 996 amended in place (no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes

A cloud Sylo back from a computer put back only what its session intent names, `core` and `conversation`, so a record of `files` (or `connectors`,
`profile`, `workspace`) held the Sylo for ten minutes while the server sent `rekey` every five seconds, which brings only another session, and was
never put back; the blobs of those scopes the import couldn't write were passed over, and their package files deleted with the rest.
The server now takes a device's sub-intent for those scopes: it asks once in the hold for each scope it has something of (`intent_request`,
`reason` `use`, rule 102), waits at most a minute from asking, and puts that scope back under it; it sends no `rekey` for them. Nothing of `vault`
or of a routine's scope is put back, and neither holds the Sylo. A blob the import couldn't write waits with its package file, which stays at the
backend until the blob is stored. Every intent is registered before the backend is asked under it.
The import restarts the object at once, and the home's store goes then: what is left to put back is the server's own, which no package
carries, and goes back when an intent naming its scope next comes, as the session that brings it is taken. A home's store left past the hold had every later package (a
move to a computer) refused `refused`; a store an earlier server left that way goes the same way when the object next starts.
