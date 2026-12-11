# A full device says in hello that it can answer a sign-in

- **PR:** #2483
- **Rules:** none changed; it narrows what rule 915's `holder` counts (capability `vault_holder`); capability `signin_answers` (`CAPS`), no new minor and no new rule number
- **Deep-gated:** yes

Capability `signin_answers`. A full device (an app) names it in `hello.caps` only while it can answer a request for the Vault from its own Vault: its presence key is a biometric one (a Mac with Touch ID keys, a phone with a fingerprint or face), the same fact that decides whether its sign-in card offers any saved login or seed.
A device with software keys, a passcode-only key or none does not name it, and says so again on its next `hello`: a device whose answer to this changes closes its connection and opens another, since a `welcome` settles the capabilities once.
It carries nothing of the Vault, the login or the person.

The edge counts a full device as a holder (rule 915's `holder`, and with it `hold`) when it named `signin_answers`, or when its build has no word for it: a connection that speaks `signin_hold` and not `signin_answers` is not counted, one that speaks neither is, as before.
So a Mac that cannot answer no longer makes a browser's web app say that a device is there to finish the sign-in; with none that can, the web app says at once "Open Sylo on your phone or Mac to sign in."
The capability changes no frame and no member, and a connection that does not speak it is sent nothing different; the request is answered by whichever device answers first, as before.

A build that already speaks `signin_hold` and does not yet name `signin_answers` is not told from a device that cannot answer, so it stops being counted once the edge has this change, until it updates: the apps are updated before the edge is deployed.
The capability follows the device's presence key alone (the part of the Vault card's withheld reason that is a property of the device); the Vault being read, or the connection being away, are moments and do not take it away.
