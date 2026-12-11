# A document's result asks for it in words, never by its id; what-i-can-do says contacts plainly

- **PR:** #2709
- **Rules:** `sylo doc write` result (amended in place), 78 (wording only; no new rule, flag, code or operation, no wire change, no client protocol minor or capability; deep-gated)

**`sylo doc write`.** Its result ends with one more sentence, "Say what you made in your words, never its id.": the card under the next message names the document, and a reply that wrote the id showed the person a string of letters (seen on staging, the reply to "Can you give me an overview of your capabilities" ending in a bare document id above its card).

**Rule 78.** The `details` line of `what-i-can-do` says "keep your contacts, with numbers, emails and birthdays, and fill in forms", and with no Mac the opening says "keep your contacts" (was "contact details"), so a short summary keeps contacts. The approvals topic says "Transcendence: I act first and tell you after, even signing in. Payments always ask." (was "signing in included. Payments still ask.", which a page rewrote as "payments included in nothing").
