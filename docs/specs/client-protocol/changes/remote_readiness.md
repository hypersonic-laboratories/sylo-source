# Remote says how each computer stands

- **PR:** #3470
- **Rules:** 79 (the `hosts` frame), 844 (`remote_sessions` `away`) amended in place; capability `remote_readiness` (`CAPS`), no new minor, no new frame and no new rule number; device-host change `host-readiness`; deep-gated (it shows what the read gate says)

A `hosts` frame's listed computer may carry two members. `remote` is `{ state, until? }` on a computer that is connected: `state` is one word of the host's own list, in the order a person has to fix things in: `remote_off` (the person turned Remote off on that computer), `update_sylo`, `no_claude`, `needs_setup`, `signed_out`, `no_login`, `out_of_credits`, `account`, `limit`, `needs_access` and `ready`, and `until` is a time and only with `limit`. `away` is `asleep` on a computer that is not connected and said it was going to sleep before its link closed, beside the `since` it always carried.
`remote` is held only while the host's connection is open and is never kept: a computer that is not connected has none. `away` is kept with the link as content-free metadata and goes with the host's next `host_hello`. The server interprets neither: it carries the host's word. What only the server knows (asleep, offline, not answering) is not a word of a host.
A `remote_sessions` `away` entry may say `asleep` as its `why`, for a computer whose `hosts` entry says `away`.
A connection that does not say `remote_readiness` in its `hello` is sent `hosts` without `remote` and `away`, and `asleep` in a `remote_sessions` `away` as `offline`, the rest as it was.
