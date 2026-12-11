# A login your Sylo makes for a sign-up, and a device adopts it into the Vault

- **PR:** (this PR)
- **Rules:** new rules 360 (a pod-made copy), 361 (making a login) and 362 (adopting a pod-made copy), claimed in #498; rules 68, 299 and 122 amended in place; a new error code `not_made`; new operations `make_pod_login` and `adopt_pod_login`; the vectors are in a file of their own, `crypto-objects-made`, and the main file's cases are unchanged
- **Deep-gated:** yes

A pod copy (rules 299 to 301) is read-only for the person's Sylo: it fills what a device put there. A sign-up has no login yet on any device, and the model may never type a password, so the Sylo could not finish a sign-up while the person's devices were away or could not answer for the Vault. This change lets the core make the login: `make_pod_login` draws a new item id and a password from the core's own random source, keeps them in a pod copy sealed to the current `logins` epoch, and seals the fill of that copy to the fill key, in one call, with the same `logins` hold, request checks and origin binding as rule 301. The password is in those two seals alone. `adopt_pod_login` is the device's side: it opens the copy with the `logins` secret its own data key gives, refuses one a device made (`not_made`), and writes it as a Vault `login` at version 1 with `ext` of `{fills: "own", made: "pod"}`, so the login is an ordinary one from then on.

**A pod-made copy** is rule 299's object at version 1 with one origin, no `never` hosts and `ext.made` of `"pod"`. `ext.made` is the only thing that tells it from a device's copy, and any other value is `invalid_object`; copies without it decode exactly as before, so no existing case changes.

**The password** is 27 characters: four groups of six of `A-Z a-z 0-9` joined by `-`, drawn by rejection sampling (bytes of 248 and over skipped, the rest taken modulo 62) and drawn again until it holds an upper-case letter, a lower-case letter and a digit. A site with a short or strict rule may refuse it; that is a later change's to settle.

**What changes for a device.** Rule 68: a device names `logins` in a task intent for a browser task, and signs a `logins` sub-intent, also when the connection said the person's Sylo makes logins (the client protocol's change for it), not only when a login says `own`. Key release rule 70 says the same for a task key. No intent names `vault`, and the Durable Object holds `logins` only while an intent a device signed is live.

**What does not change.** No general operation opens or seals the scope `logins`; `seal_pod_fill` is still the only call that reads a copy, and now `make_pod_login` the only one that writes one outside a device. The backend holds only the sealed copy.

Vectors: `docs/specs/crypto-objects-made/v1.vectors.json`, with a fixed random tape for each case that draws.
