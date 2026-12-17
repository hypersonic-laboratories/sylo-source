# Checking a contact against the first id the reader holds

- **PR:** (this PR)
- **Rules:** rule 350 (its inputs, steps 1, 2 and 3, and "First sight") amended in place, with its row of the Operations table, the row of `contact_mismatch` in the Errors table, the Security considerations' "First sight is trust on first use" and the Vectors list; claimed in #498 as the crypto objects' part of multiplayer phase 1 (the people spec's 1.6); no new rule number, object, tag or error code; the vectors come with the core's code
- **Deep-gated:** yes

`verify_person` takes an optional `first_id`, 32 bytes: the id of the contact's line statement 0 as the reader got it from somewhere no
server can change, an invite link or a join proof (the people spec's rules 22, 28 and 32). With no pin, a served statement 0 whose id
isn't `first_id` is refused `contact_mismatch` at once, before the statement is checked any further; with a pin, a `first_id` that isn't
the pin's `first` is refused the same way. A `first_id` of another size is `invalid_object`, with a pin or without, at step 1 before anything else. With no `first_id` nothing changes.

Until now first sight was trust on first use of the backend: a reader with no pin took whatever line was served for the account id it
held, so a backend could serve a line and a card of its own making. A reader that holds the first id out of band takes only the line the
account itself began, so the backend can refuse or delay, and never choose the keys. `contact_mismatch` was the code for a line other
than the one pinned; it now also names a line other than the one the reader was told of. A test pair's reader holds no first id and stays
at trust on first use, as stated. The cases to add: the right `first_id`, taken; a changed one, `contact_mismatch` ahead of a forged
signature; one of 31 bytes, with no pin and with a pin, ahead of a line too long; with a pin, the pin's own and another; and a line started over against the old line's first id.
