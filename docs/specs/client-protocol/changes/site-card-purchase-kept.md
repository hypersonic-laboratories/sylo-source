# A purchase with the site's own card that went with no card is kept like any other

- **PR:** (this PR)
- **Rules:** 664 amended in place; no new rule number, no wire change, no capability, no minor

A purchase with the site's own card (the commands spec, rule 110) goes with no approval card, so no device signs it. Rule 664's record was written only when an
approval card's action was carried out, so such a purchase was carried out and kept nowhere: no record for the person, and nothing for the commands spec's rule 107
to tell a repeat of it by. The server now keeps it as it keeps an approved one, in the same sealed purchase table for 120 days, with its action object, how it
ended, the page after, and its shop, total, currency and the conversation's newest `seq`, and with no approval, since none was given. It is kept once its press went
(`submitted`) or may have gone (cut off: `failed.outcome_unknown`); a press that was held, which bought nothing, keeps nothing. Nothing reads a kept record's approval
as consent, and no frame carries the record.
