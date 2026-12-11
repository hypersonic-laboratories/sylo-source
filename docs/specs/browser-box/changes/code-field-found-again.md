# A code's field is found again on a page that moved on, like a password's

- **PR:** #2482
- **Rules:** 79 and 80 (amended in place; no new rule number, op, error code or flag, no wire change, no client protocol minor; deep-gated)

Rule 80's step 1 found a password's field again when the page moved on under the fill while the person answered on their device, and said a code's place
was never found again. A code page moves just as often (a sign-in that reloads as the code step draws, or redraws its form), and the fill then failed
`changed` and sent the task round again with a new request. Now a code's pending fill finds its field again once, in the same frame of the same tab at the
offer's frame origin and top-level origin, when the page holds exactly one place for a code: one code field of no group, or one code group (rule 130)
with a code's field among them and as many fields as the offer's `parts`. A page with two code fields, a group of another size, another site's page, or
no code field is as before (`not_found` when the field's frame went, `changed` when its document did not), and a page that moves again after the field
was found again fails step 3 `changed`. A page that took the whole entry and went on keeps `after_insert`.

A password's refind now also requires its form (or a document without one) to hold no field of a new password or a card, the test rule 78 makes of a
sign-up form; before, only the field itself was held to `new-password`. The run's fill key and the fill's id are the request's for its life (rule 79, as
before), so a seal the device made for the offer's document opens against the new one's origins, which are the same.

The person's Chrome runs the same code (its fills are the box's), so one rule serves both routes; the extension must be rebuilt to carry it.
