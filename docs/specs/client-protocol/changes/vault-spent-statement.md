# A locked unlock stays spent for its own 12 hours

- **PR:** #2211
- **Rules:** 1078 amended in place; no new rule number, no wire change, no capability
- **Deep-gated:** yes

A statement a `vault_lock` spent is refused by `vault_unlock` until 5 minutes past the statement's own `until`, not past the end of the device's web entry that happened to bound the connection: an entry that ends and is renewed makes it good again for no one.
