# A login request carries the choices the person already said

- **PR:** #3666
- **Rules:** none written (no rule number, no client protocol minor)
- **Deep-gated:** yes (the Vault, the client protocol)

Capability `vault_login_choices`. A `vault_request` whose ask is `what: "login"` may carry three more members, all optional and none a secret:

- `method`: how the login signs in, one of `password`, `social`, `email`, `passkey` (the screen offers `passkey` only on a login that already signs in with one, so an add that names it opens with the password choice). An edit may carry `method` and `provider`, never `fills`.
- `provider`: who a social sign-in is with, plain words of at most 40 code points. Allowed only with `method: "social"`.
- `fills`: `ask` or `own`, who answers a sign-in with the login ("Ask me first" or "On its own"). Allowed only with `op: "add"`.

The device opens the real Add a login screen with those choices already picked. They only preselect: `fills: "own"` is written only after the passkey check that names it, as when the person picks it themselves, a device that cannot confirm writes `ask`, and a store build ignores `fills`. The answer (`vault_answer`) is unchanged and carries nothing of the choices.

A connection that did not say `vault_login_choices` in its `hello` is sent the request without the three members, and the form opens as it did before.
