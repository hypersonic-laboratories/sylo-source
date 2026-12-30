# A web device reads its own account's talk card

- **PR:** the one that adds this file
- **Rules:** rules 148 (its table and a paragraph under it), 204 (step 1) and 237 amended in place, and the Errors and Security
  considerations sections. No new rule, route, member or error code: a row of rule 148's table for `get_person`, which the backend's part of the same PR adds (multiplayer phase 3,
  PR 15c2)
- **Deep-gated:** yes (what a web device reaches)

A browser's key page makes a chat's objects under the account's newest talk card, checked on its own chain (client protocol rule 1176). Until
now it was told which card was the newest by the app's page, and its stored high-water mark kept it from going below a card it had checked
before; a page that had never seen the newer card could still be handed an older one by a script on the app's origin. `get_person` already
serves the account's own newest talk card (rule 237), but rule 148's table didn't name it, so a web device couldn't read it.

**The row (rule 148).** `get_person` is added with the condition that the path's `account` is the user's own account, the same shape as the
rows of `get_scope_wraps` and `get_talk_wraps`, which reach the device's own wraps alone. It takes no request proof, so the device is the
session's. A web device so reads its own account's record: the account's own line and card, which every related account is served already,
and its newest talk card. Another account's record, related or not, is refused `proof_refused` with `wrong_device` at rule 148's step, before
rule 204's checks, so it learns nothing of whom the account is related to. Nothing else is added: the person routes that write (`put_card`, `put_line`, `put_talk_card`), the contacts and
the talk wraps' writes stay a full device's.

**A count of its own (rule 204, step 1).** A web device's reads of its own account's record count apart, by the device, at most 1200 in an
hour, refused `rate_limited` with `Retry-After` past it as the account's count is. They spend none of the account's 600, so a busy browser,
which reads before its makes, never keeps the account's phones from reading their contacts' records. The backend tells such a read by rule
148's own test: the session is a web device's, or the newest head lists the request's device as a web entry. The edge's reads and every
other device's count toward the account's 600 as before.

**What it gives the key page (rule 237; client protocol change `key-page-fetches-own-card`).** At the unlock and before a make the page reads
the card itself, at most once in 10 seconds, checks it on its own chain, and refuses a card the app names that is older. A backend that keeps a newer card back leaves
the page where it was without the read; one that serves an older card lowers nothing.
