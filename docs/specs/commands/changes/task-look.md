# `sylo task look` tells the main thread what page a browser task is on (lab)

- **Rules:** no new numbered rule; a lab-only action of `sylo task` (no flag outside `--id`, no wire change, no client protocol minor or capability; deep-gated: a new read of outside content into the model's context)

`sylo task look --id <task>` answers for a browser task going now whose chat is the reader's (the main chat for the main thread; another chat's id is `not_found`, as for `sylo task peek`). It is a `read`, so the answer is fenced as outside content and marks the reader as having read outside content. It runs only in a lab-family mode; elsewhere it is `not_allowed`, and its manual is not listed.

It answers from the page the task last read (no call to the browser, no picture): the page's title, its site and path (no query or fragment), how long ago the page was read, the task's last 5 steps as `sylo task read` gives them, and up to 40 node lines of role and name.

**Never shown.** No field's value. A node with role `password`, with state `fills-password` or `fills-code`, or a field whose name reads as a card number, expiry, security code, account or bank number or one-time code. A card number in any string (13 to 19 digits that pass the card check). On a page that names a code, every standalone run of 4 to 8 digits. Any key-shaped piece (the loop's secret-shape cut). A sign-in, check or verification page, or any page with a password or code field, is told by title and site only.
