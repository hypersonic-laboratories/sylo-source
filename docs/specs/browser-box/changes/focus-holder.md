# A fill that cannot make its field ready says what held the focus

- **PR:** #2713
- **Rules:** 80 (the `detail` sentence amended in place; no new rule number, op, error code or flag, no wire change, no box minor bump; deep-gated)

`focus_ready` meant any of a thief holding the focus and five errors that are not about focus at all (Chrome refusing `DOM.focus`, the focus not
readable, a script or key failing). Pilot runs 7 and 8 on a site whose sign-in field the box could not focus ended there with nothing typed and nothing
to say why. From this change the last failed try of making a field ready reads where the focus is, once, and the `detail` is `focus_ready.<holder>`:

- `page`: another element of the field's own document (not inside a closed shadow root). An element of a document above the field's frame is
  `frame_same` or `frame_cross` by that document's origin against the field's.
- `closed_shadow`: an element in a closed shadow root of the field's document, or a host whose root can't be read (where an in-page password manager's menu lives).
- `frame_same`, `frame_cross`: a frame of the field's origin, or of another origin the box can read.
- `frame_unreachable`: a frame element whose frame the box holds no session for and can't read (a debugger is refused another extension's page).
- `none`: no element has the focus, or the body does.
- `refused`: Chrome answered `DOM.focus` on the field with an error. `unreadable`: where the focus is could not be read. `script`: the box's own empty
  or select script, or a key it sent, failed.

The read sends no input, no focus and no script that writes, and happens only after the last try failed; nothing is inserted or keyed unless the focus is
found on the field, as before. Only the word leaves the box: never an element, a label, an origin or an address. The one-more-try for a focus a page takes
for a moment is unchanged. Other steps (`focus_insert`, `focus_after`, `stale`, `document`, `address`, `value`, `gate`, `nodes`, `after_insert`) are as before.

Your Sylo keeps a `detail` only when it is a `FILL_STEPS` word or exactly `focus_ready.` and a holder word (`packages/protocol/src/box/fill-steps.ts`);
the log line and the task's activity line carry it (`Sign-in stopped: page_moved (focus_ready.closed_shadow)`; in lab, where the level alone decides a sign-in, only the log line, change `signin-self-quiet-lab`). An older edge reading a new word
drops it. When the word is `closed_shadow` or `frame_unreachable`, another app in the person's browser holds the field, and the sign-in stops at once,
after one fill and one request to the device, as `focus_taken` (the commands spec's stop reasons), with the words "Something else in your Chrome, like a
password manager's menu, kept taking <site>'s sign-in field, so nothing was typed. Close it and ask again, or sign in to <site> yourself." Every other
holder keeps the path a fill that the page moved had: once more on the page as it is, then `page_moved`.

The cloud box and the extension run the same code.
