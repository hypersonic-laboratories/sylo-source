# Asking a server for its proof over HTTP

- **PR:** (this PR)
- **Rules:** new rule 370 (the route a device asks a server's proof on), claimed in #498; rules 363 (the `use` row) and 365 (the proof's request) amended in place to name it, with the order of checks and the Security considerations; no new object type, operation, error code or vector
- **Deep-gated:** yes

Change `server` says what a server proof is and how the device's core checks it, but not how a device asks for one. A device now asks by a `POST` to
`/.well-known/sylo-server` at the origin it dials, with a JSON body holding nothing but the nonce its core drew, and the server answers with a proof
made for that nonce, now, by its identity key. The request carries no credential and the server keeps nothing of it, so the route can be asked before
a device holds anything of the person's. The table of rule 370 gives each answer, refusals included, as both sides read them: the device follows no
redirect and reads only a 200's `proof`, of at most 5462 characters, and anything else is no proof. Only a server with an identity key has the route;
on Sylo's own deployments the path is answered as any path their edge doesn't serve.
