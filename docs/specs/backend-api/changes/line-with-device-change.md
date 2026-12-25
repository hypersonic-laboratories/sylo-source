# A device change a trusted key signed brings its line statement

- **PR:** the one that adds this file
- **Rules:** 22 amended in place. No new rule number, route, member or error code
- **Deep-gated:** yes (which heads the backend stores, and with what)

A head whose device-change statement a trusted `biometric` key signed changes the trusted set and carries no `signers` (crypto objects rule 331,
step 3): a second phone approved on the first, or such a phone removed. Rule 22 wants the line statement with it on an account that has a line. It
also said, from 1.55, that a head with no statement changes no trusted set, so that a `line` with one is `invalid_request` before the chain is
checked. The backend did both, so it refused these heads with their statement and without it, and an account that has a line could add no phone
that way and remove none.

A `line` is now refused before the chain is checked only with a head that carries neither `signers` nor a device-change statement. With any other
head the chain says whether it moves the line, as it did for a head with `signers`, and a `line` with one that moves nothing is still
`invalid_request`, once the chain has taken it.

**What it costs.** Such a refusal leaves the chain the backend holds in memory one head ahead, so its next use opens the stored one again, as a
head refused `line_missing` always did. Only a head the chain takes gets that far: the identity key signed it, and a presence key of a listed
device signed its change for that very place in the chain.

**Vectors.** The crypto objects spec's `peers` file gains four cases of `verify_own_line` for behaviour its rules 331 and 358 already required:
a device a trusted key approved, its removal, one a passcode key approved, and that one with a statement that says its key joined. No case there
had a head that moves the set by its device change alone. This spec's own vectors don't change.
