# A fill whose look at what is on top gets an error says so, after one more look

- **PR:** si11-typed (deep-gated)
- **Rules:** 80 (the `detail` sentence amended in place; no new rule number, op, error code or flag, no wire change, no box minor bump)

Pilot run 9 ended an Evernote sign-in at `no_way_in:not_typed` with the box's answer `failed` and no step: the fill never reached the focus. Before its
first key a fill looks at what is on top where each field sits. Chrome's answer to that look (`obscured`) was always a refusal with a code; an error
from Chrome (the node on top no longer resolves because a page or an extension's in-page UI drew it and took it away) went up unnamed and the call
answered a bare `failed`, which the edge reads as no way in, at once.

From this change the look is made twice when Chrome gave an error and not an answer: the field is focused again between the two (`DOM.focus`, no
input, no key), after the page's usual moment. A refusal is an answer and is never looked at twice. A second error fails the fill with `failed` and
`detail` `look_top`, a fixed word your Sylo may log (`packages/protocol/src/box/fill-steps.ts`); an older edge drops a word it does not know.
Nothing is typed before the look passes. An identifier's field is still confirmed after its insert by its length alone (`value`), as before.

The cloud box and the extension run the same code; the extension ships to staging and local builds only.
