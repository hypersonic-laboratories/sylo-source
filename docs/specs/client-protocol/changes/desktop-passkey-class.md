# A Windows PC with a TPM and Windows Hello fills saved logins

- **PR:** #2491
- **Rules:** 592 and 593 amended in place (no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes

A Windows PC whose presence key is kept in the TPM, with Windows Hello set up, checks the person with the presence class `passkey` (crypto objects rule 250), so it offers "Use saved login" and seals the fill after Windows Hello, face, fingerprint or PIN, as a web device does after its passkey's user verification. The key's role stays `passcode` and nothing new goes on the wire.
Still refused there, as before: cards and payments (the card store needs a `biometric` key), the device lease and so any sign-in by itself at Transcendence, and everything on a PC with no TPM or no Windows Hello.
Linux keeps its `passcode` check and offers no saved login. A Mac's Secure Enclave `passcode` key is of this class too, with or without Touch ID enrolled (change `mac-passkey-class`).
Such a PC also names `signin_answers` in its `hello` (change `signin_answers`): that capability follows the same fact as the card's saved logins, a presence check of the class `biometric` or `passkey`, so the edge counts the PC as a holder. The capability itself is unchanged.
