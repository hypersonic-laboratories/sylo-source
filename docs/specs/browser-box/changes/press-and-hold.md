# A press held down: `click_at` takes `hold`

- **PR:** #5890
- **Rules:** 184 (amended in place; no new rule number, op or error code). Browser-box `hello.minor` **49** (claimed in #498). Commands spec: the
  `click` row and rule 83's point paragraph amended in place, no new minor.

Many checks for people ask the visitor to press a button and keep it down until a bar fills (HUMAN's "Press & Hold", seen on Wayfair, Bloomberg
and Ralph Lauren in Browser Use's Stealth Bench V1). The box had no way to do that: a `click_at` presses and releases at once, and a `drag` that goes
nowhere is checked and sent as a click. On the drag rerun of Dec 8 (UTC) the runs on those three sites mostly tried a drag of a few pixels on the button, which was refused or
let go too soon, and all nine failed.

From minor 49 `click_at` takes `hold`, 1 to 10 whole seconds. Everything up to the press is a click's: the probe, the judgement of a named control,
the checks where the pointer has come to. Then the button stays down at the point for the seconds asked, and comes up there; a cancel brings it up at
once, as a drag's release does. The call's budget grows by the hold (rules 20 and 30), and a hold the budget left can't cover is refused with `budget`
before anything is pressed. A probe takes no `hold`.

A click lets the page change for a tenth of a second between the check and the release; a hold, for up to ten. So the box notes the element under the
point just before the press, finds the control under the point again every half second while it holds, and lets go as soon as it is another element or
none (the check filled and went, the site's own button took its place, the page moved), and the answer says how long it held. The release still goes to
the point, so what took the control's place gets it, but within about half a second of the change rather than up to ten seconds later. It compares the
element and not the words, since a button that asks to be held often changes its words while it fills. Each lookup is raced against the hold's end and a
cancel, so a slow page never keeps the button down past either. The command line's `sylo browser click --x --y --hold
<seconds>` sends it, and the check-for-people line names it.

A browser of an earlier minor, such as a person's Chrome that has not updated, is never sent `hold`: your Sylo answers `unsupported` with the detail
`older_browser`, and the task is told `This browser can't hold a press yet. Nothing was pressed.` The person's own Chrome runs `click_at` by the
same code as the cloud box, so it holds the same way. Its picture gate, which keeps a live view's pictures from setting the drawn scale aside while a
button of Sylo's is down, now waits for the release for up to the longest hold and a second (it waited one second), so a view's pictures do not start
again in the middle of a hold.

Not done: a press held by ref (`click --ref --hold`). The buttons these checks draw are usually inside a frame of another site, which a point reaches and a
ref does not.
