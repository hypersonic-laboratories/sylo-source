# The vault-only web connection

- **PR:** #2190
- **Rules:** 1077 and 1078 added; 591, 595, 916 and 918 and the `welcome` member `challenge` amended in place; capability `web_vault` (`CAPS`), no new minor
- **Deep-gated:** yes

A web device's key page may answer the person's sign-in requests without a phone.
It opens a connection with the role `vault` (only from the key page's origin; any other origin is refused with 403), whose `hello` names minor 273 and `caps` with `web_vault`; the `welcome` carries a `challenge`, and the page's first frame is `vault_proof`, the connection proof its web device's background key made over that challenge.
The connection stays locked, and takes and sends nothing about the person's chats, until `vault_unlock` carries the unlock statement one passkey check made, with a resume proof for a reconnect; `vault_lock` locks it again.
`vault_state` tells the page whether it is unlocked and until when; `vault_refused` says why a frame was not taken.
A server answers a `signin_answer` or `signin_decline` only from a proved, standing, unlocked connection before the statement's `until`; any other is dropped with `error device_required` and a `vault_state` that says locked.
An unlocked vault connection receives the person's `autonomy` and every open `signin`, and while one is unlocked the phone is not sent the notice for a request the page can answer (rule 1078).
A client without the capability never sees the frames: a `hello` that does not say `web_vault` on the role `vault` closes the connection with 1008, and the frames are lowered away for a connection that does not speak it.

The role `vault` takes only the edge token of a web device's session, which says `vault` (backend API spec, rule 148); that token opens no other connection (a client's, a host's, a view, a dev route), whatever the `Origin` it sends or leaves out.
