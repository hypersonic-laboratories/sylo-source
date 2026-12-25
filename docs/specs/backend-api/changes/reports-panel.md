# The team reads, handles and answers its reports from the review page

- **PR:** the one that adds this file
- **Rules:** 241 new; 115, 116, 180 and 210 amended in place (no new error code; four new routes, `list_feedback`, `get_feedback`, `post_feedback_handled` and `post_feedback_answer`; the vectors are unchanged)
- **Deep-gated:** yes (staff read people's own words, and an email goes to a person)

The reports people send the team (rule 113: a reply they report, an issue with the app) were read with a query in the backend's database. The review
page now lists them, opens one whole, marks one handled and answers its sender by email, through four review routes that take the page's own key alone,
as rule 180's do.

The list holds no word of any report. A read is recorded first, with the reviewer the page names, then logged and served: the record and the line hold
which report, who and when. A reviewer never learns whose a report is: neither the account nor the address is in any answer, and an email goes to
the address the backend holds.

An answer is kept under an id its form carries before its email is sent, so a form sent twice, or again after a lost answer, is one email at
most. How the send ended is kept and shown, the case where nobody knows included; the backend never tries one again by itself, as it does its other
emails.

The records and the answers go with the report: 90 days after it came, or with its user.
