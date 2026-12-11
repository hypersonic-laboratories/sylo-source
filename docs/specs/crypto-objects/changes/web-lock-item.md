# A web device opens a lock item

- **PR:** #3293
- **Rules:** none new; rule 303's item and rule 142's refusal, through the web device's existing vault read
- **Deep-gated:** yes

A web device's vault read gains one operation, `web_device.open_lock_item`: it opens one `vault` record of the kind `lock` (rule 303's item, `{lock, kid, ls}`,
checked as every item of that kind is) with the device's `vault` scope secret, through the same open as `open_vault` and with its rollback check, and gives
`lock`, `kid` and `ls`. Any other kind is refused with `invalid_object` before the record is opened, so no login password, card or seed reaches the key page
through it (rule 142 holds). The key page holds `ls` only to seal it again under the `locked` key (rule 306) and wipes it after. No new object, statement, tag,
rule or error code, and no vector case: the item and its framing are rule 303's and `open_vault`'s, which their cases already cover. A web device seals no lock item
(there is no `web_device.seal_lock_item`): a lock is set up on a phone or a computer.
