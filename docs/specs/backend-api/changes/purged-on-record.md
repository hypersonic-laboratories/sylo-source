# A device erases a deleted account's keys on the backend's record of the purge

- **PR:** #6426
- **Rules:** 9, 123 and 124 amended in place (no new rule number or error code; one new route, `get_purged`; the vectors are unchanged)
- **Deep-gated:** yes (when a device erases its keys)

`get_purged` (`GET /v1/purged/{account}`) says whether the backend purged an account, from the record it already keeps for good (rule 123), as one boolean.
It takes no credential, since the purge ends every session of the account's, and counts toward the limit on joiner's requests from one address.

A device erased an account's keys once a deletion it had checked was past its wait and the backend refused its session. Both also hold for a phone that
was offline while another device kept the account, and whose session lapsed later: it erased the keys of an account that lives. It now asks first,
and erases on `true` alone. It still needs the deletion it checked, so the backend's word erases nothing by itself.

A device that signed out during the wait, or on which another account took the phone, never read the purge, and kept the account's keys aside for good. It now
asks at each launch, for each account it holds a checked deletion of whose wait is over. One that left before it read any deletion of the account still holds
nothing to act on, and keeps them.

A backend without the route answers `not_found`, which erases nothing.
