# A routine whose signer left the chain is signed again

- **PR:** #6181
- **Rules:** 50 (amended in place; no new rule number, route, code or vector; the Worker is unchanged; deep-gated)

A routine intent whose signing key no longer stands, as when the device that signed it is removed, is refused `intent_refused` with
`unknown_key` (or `wrong_key_role`, `bad_signature`, `wrong_device`). Rule 50 listed these with the refusals a device mends by depositing
again or renewing, but no device left holds what that needs: the device that signed it kept the intent, and it is gone. A look routine a
device signed with its background key, such as the routines that come with Sylo, then never ran again. From this change these refusals ask
the person to sign the routine again, as `expired` does (rule 42), which a look routine's device does with no tap (client protocol rule 988),
and your Sylo checks each routine's newest intent whenever the keys come, so a removed device's routines are signed again before an
occurrence is refused for them.
