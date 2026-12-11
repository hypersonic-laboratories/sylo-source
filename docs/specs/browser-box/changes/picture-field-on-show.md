# A picture is withheld for a secret-class field that is on show, not for one the page keeps out of sight

- **Rules:** 158 (amended in place), which rules 157, 181 and 183 apply; the error table's `secret_field` line (no new rule number, op, error code or flag,
  no wire change, no box minor bump; deep-gated)

Rule 158 refused a picture of any tab that held a secret-class field the box had found, whether anything of it was painted or not. Shops carry such
fields out of sight on most pages: a sign-in in a menu not open, a gift card's number further down the cart, a password moved off the page for a
script. On a run of 500 everyday shopping tasks, 879 of the 1,714 `look` calls were refused for it, on product pages, carts and search results, and
the task worked from text alone where the answer was in a picture (a colour, a size chart, a product shot).

What a picture shows is the tab's visible area. A field none of whose box is there is in no picture, so withholding the picture for it protects
nothing. Rule 158 now refuses for a found field that is **on show**: any part of its box, as Chrome lays it out in the tab's own pixels, inside the
visible area. Chrome maps a field of any frame of the tab's own process to those pixels, transforms included. A cross-site frame's quads are in its
own pixels, which a transform on its frame element (a scale, a rotation) can put anywhere, so a field there that lays out a box is on show whenever
the frame's element is. Everything else stands:

- **Erring towards on show.** What paints over a field (another element, a dialog) and how faint it is (`opacity`, `visibility`) are not read: such a
  field is on show. A field the box can't place, because it has no DOM node, its frame's session or place in the tab can't be found, or a lookup fails,
  is on show, and so is one whose box has a size or a place that is no number. Only two answers make a field not on show: every one of its boxes is
  outside the visible area, or Chrome gives it no box of any area and its own list of boxes, read in a script world of the box's own (which the
  page's scripts can't reach, so they can't change what `getClientRects` says), is empty.
- **Checked again after.** A field that comes on show while the picture is taken (a menu that opens) drops the picture with `changed`, as a page that
  moved on does.
- **Pending work.** A tab with a fill, a payment, a checkout or a payment's hold pending is refused whatever is on show, as before.
- **The cover.** A `look` still blacks out every text field that holds anything and every card number, code and token the page draws as text (rule
  183), and refuses a frame it can't read.

The cloud box and the extension run the same code.

What the box does not read, and why that is no gap in what this rule guards: what a field paints outside its own box (a `text-shadow` far off, a
reflection, an editable region of no size whose text overflows) and where a field the page moves stands at the moment of the shot, between the two
looks. Both are the page's own doing with its own fields; for `look` the cover blacks out each field's box, and a still or a thumb is sealed and
never shown to the model.
