# A Mac with no Touch ID answers the Vault with its password

- **Rules:** 592 and 593 follow the presence class, which crypto objects rules 31 and 250 amend in place (no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes

A Mac's presence key kept in the Secure Enclave is made with the system's user-presence access control, so it signs only after the system's sheet: Touch ID, or the Mac's password where no fingerprint is enrolled. That check is of the presence class `passkey`, as a Windows PC's Hello check is (change `desktop-passkey-class`). The Mac, which says nothing of it before, then offers "Use saved login", seals the fill after the sheet, and names `signin_answers` in its `hello`, so the edge counts it as a holder.
Unchanged: a Mac with an enrolled fingerprint keeps its `biometric` key and class; cards, payments and the device lease still need the `biometric` key; a Mac whose keys are software (a development build, no Secure Enclave) is marked `dev` or `soft` and never checks with `passkey` (rule 245). A cancelled sheet answers nothing and leaves the request for the person's other devices.
