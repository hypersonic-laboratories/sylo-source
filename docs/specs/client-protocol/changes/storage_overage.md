# Storage past the plan is told on the usage frame

- **PR:** #2936
- **Rules:** 780 amended in place; capability `storage_overage` (`CAPS`), no new minor and no new rule number
- **Deep-gated:** yes

The `usage` frame (rule 780) may carry `overage`, to a connection that speaks `storage_overage` alone: `{ bytes, monthly, balance, held }`, all whole numbers.
It is sent only while the backend's count of the person's records and blobs is more than their plan's storage less the reserve kept for what only the person's object holds, and then `bytes` is that much more (1 or more).
`monthly` is the Sparks a month those bytes cost to keep, `balance` is the Sparks the person has for it, and `held` says that a save that would grow the person's storage is refused now, because the balance does not carry the bytes.
`limit` in the frame stays the plan's, so the bar reads honestly.
A connection that does not say `storage_overage` is sent the frame without `overage`.
Nothing is deleted for want of Sparks: a held Drive still opens, downloads and deletes, and only a save that grows it waits.
The members are numbers and a flag; no log line or event holds the person's bytes, balance or account.
