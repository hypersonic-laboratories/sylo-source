# A call may type a one-time code into a one-time code's field (lab)

- **PR:** #pending
- **Rules:** 70 amended in place (item 5); no new rule
- **Browser-box spec:** 1.91; `hello.minor` 40 (`ONE_TIME_CODE_MINOR`)

A one-time code is secret-class (rules 67 and 70), so no call could put text or a key into the field that asks for one, in the cloud browser or in the person's
Chrome, and a Sylo that had read a code it was given could not enter it. From minor 40 `type` and `press` take `code`, whose one value is `true`:

- A call that says `code` is let into a field that is a one-time code's and into no other secret-class field. The kind is rule 76's `code` made narrower: `one-time-code` in
  the field's `autocomplete`, or a one-time code's words (rule 68's `codes`, but not a token's or an access code's) in its name, `id` or `name`; a PIN's field is none, and
  neither is any field that is or was a password's, whose `autocomplete` holds `cc-` or `current-password` or `new-password`, or whose words are a password's, a card's number,
  code or expiry.
- The box reads the field's kind again before each thing sent (rule 70.3), by what it reads as now: a field the page turned into a password's, or moved the focus into the
  password's of, is refused as it always was. The page gate (rule 70.4) arms the code's field as it arms any, and stops a key once the field is no longer what it was.
- The boxes of a code group (rule 131) take it when every field of the group that the box found secret-class is a one-time code's; a group with a password's or a
  card's field among them keeps its other boxes shut.
- What a call types in is never written back: rule 69 and the masking of codes in a read are as they were, the result of `type` still says only how many characters, and the answer
  of a `press` that says `code` and edits is `Pressed a key` (with `on e<n>` and `<n> times` as ever), never the keys.

A call without `code`, and every call below minor 40, is refused with `secret_field` as before. The edge sends `code` only where a lab mode asks for it and the
connection is of minor 40 or later, and never lets a task name it itself. The extension carries the same box code and says minor 40 once it is built with this change.
