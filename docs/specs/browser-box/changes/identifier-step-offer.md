# A username step is its own offer, and an identifier is confirmed by what it holds

- **Rules:** 78, 79, 80 and 81 (amended in place; no new rule number, op or error code)
- **Browser-box spec:** 1.87; `hello.minor` 37 (`IDENTIFIER_STEP_MINOR`)

A `fill_offer` for a sign-in step that asks for the account's email or username alone (rule 78) said `field: "password"`, `username: true` and nothing
else, the same as an ordinary login form, so the device was asked for a password it does not need and a login that signs in another way ended the
attempt. From minor 37 the offer says what it is, and the call can ask for exactly that:

- The answer to `fill_offer` may carry `"identifier": true`. It is present only for such a step, only with `field` `password` and `username` `true`, and
  only on a connection of minor 37 or more, so a reader of an earlier minor (which refuses a sixth member) never meets it. A reader that finds any other
  value, or the member beside a `code`, reads no offer.
- `fill_offer` takes `step`, `"identifier"` only, from minor 37 (`invalid_args` below it). A field that is a `password`'s or a `code`'s by its own
  attributes is `wrong_kind` for it; a field of a username step is offered as the step's alone even when its form shows its password field, whose field is
  then never looked for. So a by-code or named attempt, which must never type a saved password, is never given a password place.
- After the insert, an identifier (no secret) is confirmed by the field's value length, read in the box's own world, and not by where the page moved the
  focus: a page that moves the focus once the field holds text (to its Continue button, into a frame, off the field) no longer empties the identifier. The
  pre-insert focus check, the key gate, the documents and addresses read after the typing, and the clearing on any stop are unchanged, and a password or a
  code is confirmed as before. The fill steps a failure may name gain `value` (the field does not hold what was inserted) and `gate` (the key gate stopped a
  key or text, said `focus` before).
- The username a login fill typed is wiped from every result from then on, as `your account` (an address whole and in its `%40` form; anything else as a
  whole word; 4 code points or more; any case), as a password or code is wiped as `[secret]`.

The cloud box and the extension run the same code; an edge of an earlier minor settles an earlier minor with the box and sees today's offer.
