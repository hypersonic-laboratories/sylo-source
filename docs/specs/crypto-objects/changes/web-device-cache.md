# A web device seals its store of chats

- **PR:** (this PR)
- **Rules:** none new; rule 199 amended in place (a browser's store of chats), and the error table's `malformed` row. No new object, tag,
  context, operation or error code, and no vector case
- **Deep-gated:** yes

The client protocol's rule 1176 and the chats spec's rule 55 say that a browser's key page seals and opens the app's store of chats as
device-cache envelopes (rule 199) under `vault`, and the crypto core had no such seal for a web device, so the key page answered
`chats_seal` and `chats_open` with `unsupported`. Rule 199 now says how a web device does it: exactly as a phone seals its own store, an
authenticated envelope to the current `vault` epoch with the context `{"use": "device-cache", "device", "slot"}`, where `device` is always
the web entry's own id and never one the app names, and `slot` is the app's, 1 to 226 characters from `!` to `~` (`malformed` otherwise).
The core builds the context itself and takes no scope, context or device from its caller (`web_device.seal_chats` and
`web_device.open_chats`), opens only with authentication required, and finds the epoch by the envelope's key id among those the chain's last
head lists. Another slot's, another device's or another use's envelope under `vault` is `wrong_context`; another scope's or account's is
`wrong_recipient`. The key page answers the app's page with sealed bytes or the plaintext, never a key, and nothing while locked or holding no
talk secret.

The envelope is byte for byte what a phone seals for its store, so it needs no operation or case of its own: `open` and the 1.14
device-cache cases already fix it. The core's tests hold that a full device opens a web device's envelope with the same context, and the
reverse, and that a wrong slot, device, use, scope or account, an unauthenticated envelope and a changed byte are refused.

**What it gives up.** Whatever holds the account's `vault` epoch secret could open these envelopes, every full device and every other web
device that holds `vault` among them, as rule 199 already says of a phone's: `device` binds an envelope to its browser by the app's policy.
The envelopes never leave the browser's profile. A copy of the profile holds them and the key page's sealed `vault` secret, which opens only
with the person's passkey (rule 252).
