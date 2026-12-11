# A field must still be one a person can use when the fill types, in every frame up to the page

- **PR:** #2693
- **Rules:** 76, 78, 79 and 80 (amended in place; no new rule number, op, error code or flag, no wire change, no box minor bump; deep-gated)

Change `usable-sign-in-field` made one test, `usable` (rule 78's "a field a person can use"), the only one the box's sign-in scripts take. It held a
field to that test in its own document, and only when the box marked it or offered it. Three gaps are closed here, with that same test:

- **At the fill.** A fill checks every field it will type in when it begins (step 3), before each field is made ready, and just before each value is
  inserted (step 4): a field that is not usable at any of those looks, such as a password field the page made see-through after the offer, stops the
  fill with `changed`, `detail` `nodes`, and what it typed is cleared (rule 81). The look just after an insert is made where another insert of the
  same fill follows (a field hidden as it took its text stops the fill before the next value goes in) and for a password's field, the last value of a
  login (a password hidden as it took the text, in a `beforeinput` handler or a timer, is a failed fill and not a reported success). After the last
  value of a code, whether a single field or the last field of a group, there is none: the code is in, and a page that hides or swaps the field then
  is the page going on (a document that is gone is still `after_insert`). Likewise the focus: after the last value of a fill that is not a password's it may be anywhere (hidden field, focus moved to the page's own button), so a single code field is held no more than a group's last field. After the last value of a fill only a password is looked at again. The frame elements above the fields are read once for each frame of a fill.
- **In frames.** A field in a frame is usable only when every frame element from its frame up to the top-level page is usable by the same test, each
  read in the frame it sits in through that frame's own process (the walk rule 77's `sandbox` test already makes). A field in a see-through, tiny,
  clipped, `inert` or `aria-hidden` frame is no field: it gets no mark (rule 76), `fill_offer` at it is `wrong_kind` (rule 79), and the fill stops as
  above. A box that cannot follow the frames up to the top reads the field as not usable.
- **A password's or a code's own field** is held to the same test for its mark (`fills-password`, `fills-code`) and its offer; a code input a page
  hides by `opacity`, `clip-path`, an `aria-hidden` or `inert` parent, or a clipping parent under 8 pixels is not offered. The test for the field
  itself is an `input` and nothing else, as before: a `contenteditable` element that takes the role of a textbox, and a `textarea`, are no password or
  code field to fill (a textarea code field stays `wrong_kind`, as it was), and a textarea is never a password's username field. A code group holds each
  of its members to the same test: a group with a member a person cannot use is not offered. The frame elements above a field (`iframe`, `frame`, `object`, `embed`) have
  a test of their own with the same sight rules.

The cloud box and the extension run the same code.
