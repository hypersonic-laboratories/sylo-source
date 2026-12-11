# A payment from the card store is approved with the phone's passcode too

- **PR:** (this PR)
- **Rules:** rules 593, 656 and 916 amended in place; no new rule number, frame, member, value, code or capability, no wire change
- **Deep-gated:** yes

A full device offers Pay with a card on any device whose presence key asks the person itself and approves with it, `biometric` or `passcode` (rule 656), as the crypto objects spec's rule 155 now takes either (its change `passcode-approves-payments`). A device whose only check is the phone's passcode, or whose biometric key stopped opening, is no longer left out. A device with no presence key, or whose keys are kept in software (an entry marked `soft` or `dev`, whose check is the app's and whose approval rule 155 refuses with `wrong_device`), offers no card. The server's check of a `pay_approve` (rule 658) is that rule's, unchanged in every other step.

`pay_refused`'s `code` is a token, so an older server's `passcode_delay` still reads as a refusal of that approval, and the request stays open for the person to approve again.
