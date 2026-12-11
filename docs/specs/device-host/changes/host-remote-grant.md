# The server hands a host the signed Remote grant

- **PR:** #3470
- **Rules:** 122 added; 62 amended in place (the reads Remote opens need a verified grant); the gate is the capability `remote_grant` of the client protocol (change `remote_grant`, rule 1095); deep-gated

**122. The Remote grant.** A host that names `remote_grant` in its `host_hello` caps, and whose `welcome` names it back, is sent `remote_grant { grant }` right after the welcome and again whenever the person changes it: `grant` the base64url of the signed object, exactly as the person's device made it, the newest the server holds. A person who never turned Remote on has none to send.
The server only relays. The host verifies the object itself in the Rust core: the signature of a device key in the account's verified bundle head, its `account` the host's linked account, its `nbf` not in the future, and a `seq` above the highest it has seen. It keeps the newest verified object and its `seq`, and an older `seq` is ignored, so a replay cannot turn Remote back on. The host's Remote is on only for a verified grant that says `on`, and only while the person has not turned Remote off on that computer.
A grant with `on` false takes effect at once and needs no confirmation on the computer. A grant that fails any check changes nothing and is not an error frame.
