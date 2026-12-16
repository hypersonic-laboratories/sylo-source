# A server a person runs for themselves proves each connection of an app pinned to it

- **PR:** #6170
- **Rules:** 1168 and 1169 added; 8, 46, 47 and 103 amended in place; capability `server_proof` (`CAPS`), said by an install and not by a build (`INSTALL_CAPS`), no new minor
- **Deep-gated:** yes

An app pinned to a server a person runs for themselves checks that server's proof over HTTP before each socket (the crypto objects spec, rules 365 and 370). A proof over HTTP keeps the session's
secret and tokens away from an address that is not the server; it does not stop someone who can end TLS at the server's own address from relaying that proof and the `welcome`, and then injecting a
`rekey` of their own, which a device would answer with the scope keys of the epochs its session names. This change closes that: the server proves the activation of the `welcome` and of every `rekey`.

When the proof asked just before a socket says the server proves its connections (its signed `proves`), or the device's instance is marked (crypto objects rule 369), the app's `hello` names
`server_proof` and carries `serverNonce`, a nonce the device's crypto core drew for the connection and keeps until it closes. A server with an identity key keeps the nonce with the connection, and
sends a server proof with `use` `"connection"` in its `welcome` and in every `rekey` (rule 1168): made for that nonce, naming the frame's activation key object and the person's account, each
connection's own. That proof's word goes with its socket alone: a proof asked for another request, before or after it, changes nothing of that connection. The app's core checks the `welcome`'s
proof before the app sends `session` or anything else, and a `rekey`'s before it signs for it (rule 1169); until the `welcome` passed, the app names no activation. A `welcome` without a passing
proof closes the connection and the app connects no more until it is started again; a `rekey` without one is ignored and said. Every passing proof gives the device a proven activation, which the
sessions and sub-intents it signs on the connection name and are sealed to, so the keys go only to an activation the server's key vouched for.

Nothing changes for any other connection. An app with no pin, and every app connecting to Sylo's cloud or to a home, sends the `hello` it sent before: `server_proof` is not in the capabilities a
build says (`ADVERTISED_CAPS`), and no `serverNonce` is sent. A place with no server's identity settles no `server_proof`, whatever a `hello` names, and sends neither member, so its `welcome` and
`rekey` are the bytes they were. A server that predates this change refuses a `hello` with `serverNonce` as `invalid_frame` (the frame is strict), and a pinned app whose proof said the server
proves its connections stops there rather than go on unproven; any other refusal of a `hello` is a lost connection, whose next socket asks for its proofs again; a server that doesn't say `proves`
is connected to as before, until its device is marked.
