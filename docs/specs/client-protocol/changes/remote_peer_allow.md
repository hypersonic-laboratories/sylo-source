# The person allows messages from other sessions, with their passkey

- **PR:** #4122
- **Rules:** rule 844 amended in place (`remote_peer_allow`, answered with `remote_result`); rules 222 and 821 to 822 (what a passkey confirmation is) apply unchanged; capability `remote_peer_allow` (`CAPS`), one new client frame and no new minor or rule number; device-host change `host-sessions-are-claudes` (the op `code_peer_allow`); deep-gated

`remote_peer_allow` carries `requestId`, `hostId` and `confirm`, the literal `passkey`. A device sends it only after the person confirmed with a passkey on that device (Face ID, Touch ID or the passcode on a phone; a WebAuthn check with user verification on the web): a tap is not a confirmation, and a device that cannot confirm one sends nothing. A frame without `confirm`, or with any other value, is `invalid_frame`; a connection that did not say the capability is `unknown_frame`.
The server places `code_peer_allow` with `confirmed: "passkey"` on that one computer as the person's own call (it is `personOnly`, so no model, routine or command can place it). The computer sets `crossSessionInbound` to `accept` in the person's own Claude settings file and writes nothing else, and refuses a call without `confirmed`. The answer is `remote_result`: `ok`, or `refused` with the computer's code (`unsupported` for a computer that does not list the op).
This is for words to a session another program holds live (a terminal, Claude's own app, a Sylo RS session): Claude holds a message from another session until the person allows it, and the app offers this once, on the held message. The held message is sent again by the app under the same key (the computer's once-ledger writes it once), so the person never types it twice.

A browser's companion never sends it: it holds no passkey, so the frame is refused `device_required` on its connection whatever it said (rules 253 and 1094).
