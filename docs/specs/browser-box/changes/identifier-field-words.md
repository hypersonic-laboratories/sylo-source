# A sign-in's email or username field is found by its type and words too

- **PR:** #2193
- **Rules:** 76 and 78 (amended in place; no new rule number, op, error code or flag, no wire change, no client protocol minor)

Rule 78's username step, and rule 76's pointer to it, no longer need the field's own `autocomplete` to say `username` or `email`. A `textbox` that no
rule makes secret-class, of a `type` of `email`, `text` or `tel` (or none), is the field of a username step when any of these holds: its `autocomplete`
holds `username` or `email`; its `type` is `email`; or its accessible name, its `id` or its `name` holds, as rule 68 reads words, `email`, `e-mail`,
`username`, `user name`, `user id`, `login`, `log in`, `sign-in name`, `account name` or `account user`, and none of `search`, `find`, `recipient` or `payee` (and, for `account name` or `account user`, none of `number`, `num`, `no`, `iban` or `routing`). Everything else rule 78 says of the
step stays: the form (or the document without one) holds no field of a new password or a card and no password field a person can see, so a sign-up
form, a form with a password field and a search box are none; the box offers it as a `password` fill with a username field and no password field; and
it types only the login's username into it (rule 80), never the login's password. A secret-class field (rule 67), such as a `password`-typed field
named `username`, is never a username step's field, whatever it is called. The person's Chrome runs the same code (its fills are the box's), so
one rule serves both routes.

Why: many sign-in pages (Zoom, eBay, Target, any two-page form) leave `autocomplete` off the first page's field, so the fill was refused as
`wrong_kind` and the task had no username to type.
