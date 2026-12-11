# A login your Sylo makes is confirmed on a Vault device, with a card and a push

- **PR:** #5530
- **Rules:** none new (capability `vault_make`, no new minor); 1164 and 1165 amended in place
- **Deep-gated:** yes (the Vault, intents)

Capability `vault_make`. A `vault_request` whose ask is `{ what: "login", op: "make", site, username? }` says that your Sylo is making an account at `site` (a registrable domain) and asks the person
to confirm it is them, so the login it makes is saved to their Vault. It carries nothing secret, no sign-in choices (`method`, `provider`, `fills`), and no form opens for it: the card asks the
device's own check (Face ID, Touch ID, the passcode or a password; a passkey with user verification on the web).

The server sends it, as any Vault request, as a durable card (24 hours, kept through a restart, pushed to the person's phones with a line that names no site), and only to a full connection that said
`vault_make`: a connection that did not is not sent it (`CAP_LOWERINGS` refuses the frame). A device that passes its check signs a `logins` sub-intent for its connection, sends it, and then sends
`vault_answer` `done`, in that order on one socket, so your Sylo holds `logins` when it hears the answer; one that cannot check answers `unable`, which leaves the card open for the person's other
devices. `declined`, `expired` and the end of the work that asked end the request, and the work is told so. The confirmation is for the run and site it was asked for and is spent by the one make.

A device signs `logins` in two cases only: the person's Vault holds a login that says "On its own" (its lease, as before), and the person has just confirmed a make. An `intent_request` naming `logins`
is signed by neither, and the edge no longer sends one for a make.
