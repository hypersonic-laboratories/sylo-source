# A full Unlock Log no longer refuses the Worker's own receipt

- **PR:** #5745
- **Rules:** 31 (amended in place; no new rule number, route, code or vector; the Worker is unchanged; deep-gated)

The backend's `post_release` (the backend API spec's rule 175, from its 1.62) counts the `release` entry it appends toward no cap and never
answers `quota_exceeded`: what the person signed bounds releases (rules 14, 18 and 53), as read budgets bound the backend's `read` entries. So
rule 31's list of what keeps the backend from taking an entry no longer names a full log, and neither does its list of refusals that asking
again does not mend. Until this change the entry shared the service callers' 10000 a day with the backend's `write` entries, and an account
whose Sylo overwrote that many records in a UTC day had every redemption answered 503 until the next one, and every browser's connection
with it. The order is unchanged: the receipt is in the log before the release is answered, and a receipt the backend does not take, for any
reason, is a release the Worker does not make. Rule 63 is unchanged: a home's keeper appends its entry through `post_unlock_log`, which a
full log still refuses.
