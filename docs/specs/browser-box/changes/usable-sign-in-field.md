# A sign-in step counts only the fields a person can use, and a fill that stops says where

- **PR:** #2682
- **Rules:** 78, 79 and 80 (amended in place; no new rule number, op, error code or flag, no wire change, no box minor bump; deep-gated)

Three scripts of the box counted a sign-in step's password fields by three different tests: the step's own (any field with a box and not
`visibility: hidden`), the login fill's (also opacity, clip and size) and the username search's. A password field a person cannot use, such as the one a
page keeps for a password manager inside an `aria-hidden` and `inert` box of no height (Zapier's sign-in), was a field to the first and the second and
no field to the accessibility tree the third read, so the email field beside it was marked nothing and `fill_offer` at it was `wrong_kind`.

- One test, `usable`, is the only one: enabled, a box of at least 8 pixels on each side that is seen (opacity, visibility, content visibility, no
  `clip` or `clip-path`), no `inert` or `aria-hidden` element above the field (itself included, across shadow roots), and none above it that clips
  (any `overflow` but `visible`) to under 8 pixels. The step's script, the password search and the username search all take it from one fragment.
- One function, `stepOf`, decides a text field's step, and both the mark (`fills-username`, rule 76) and the offer (rule 79) call it, so a field is marked
  exactly when `fill_offer` at it gives a place. A form that shows two or more such password fields is no step (as a sign-up form is none).
- A fill that stops names where, in more words than `focus`: `focus_ready`, `focus_insert`, `focus_after` and `stale` (rule 80). `focus` stays a word
  a box of an earlier build may say; nothing but the log reads it.

The cloud box and the extension run the same code; nothing changes on the wire, and an edge of an earlier build logs a word it does not know as no step.
