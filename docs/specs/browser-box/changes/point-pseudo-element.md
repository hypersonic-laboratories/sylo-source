# A point on a `::before`, `::after` or `::marker` is a point on the element it is drawn for

- **PR:** #5878
- **Rules:** 184 (amended in place; no new rule number, op, argument, error code or flag, no box minor bump)

Chrome's hit test can answer a pseudo-element: the `::before` or `::after` a control draws over itself for its icon, its arrow or its pressed look.
A pseudo-element is no node of the document. It has no parent, no place in the accessibility tree and no listener, so the box's lookup of the control
under a point found nothing around it, took that as a step that failed, and refused the point with `changed`. A probe failed the same way, so your
Sylo told the task "Nothing was pressed" and sent no press or drag at all.

In a rerun of Browser Use's Stealth Bench V1 on staging (Dec 7), 46 points were refused `changed`, each in under 90 ms, which is the lookup's first
steps: every drag on DataDome's slider handle (Zoro, Anthropologie, Yelp) and most presses of the confirm button on Douyin's picture check. Checks for
people often draw their controls with a pseudo-element, and a page whose button or slider handle has an `::after` over it is refused the same way, at
every point on it, in a real Chrome; so is a point on a control of Douyin's own home page.

From this change a hit on a `::before`, `::after` or `::marker`, the three rule 38 already counts as their element's own, is a hit on the element it
is drawn for (`CSSPseudoElement.element`). Any other pseudo-element, such as a dialog's `::backdrop`, stays what was hit. The same hit test tells the
press check what is on top at a node's centre (rule 38); it read those three as the node's own by a walk of the node's whole tree, and now reads them
from the element they are drawn for: a node's own, or one inside it, is the node's, and a parent's laid over it is cover, as before. One answer
changes: a press that may land on the row beside a node that takes no clicks (rule 38) is now taken when the row's own pseudo-element is on top, as
it is when the row itself is; before, a pseudo-element there read as cover.
