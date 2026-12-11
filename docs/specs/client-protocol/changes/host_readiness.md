# A host says how its Remote stands, and that it is going to sleep

- **PR:** #3470
- **Rules:** rule 75 (the `host_status` frame) amended in place; capability `host_readiness` (`CAPS`), no new minor, no new frame and no new rule number; device-host change `host-readiness`; not deep-gated

A host that says `host_readiness` in its `hello` may send `host_status` with `remote` (`{ state, until? }`, one of the readiness words of `remote_readiness`, `until` a time and only with `limit`) and `away` (`asleep`). From a host that did not say it, a `host_status` with either member is `invalid_frame`.
The server takes the members as the device-host change `host-readiness` says: `remote` is held in memory with the open connection, `away` and the link's `since` are kept with the link. A host sends them only when the server named the capability in its `welcome`.
