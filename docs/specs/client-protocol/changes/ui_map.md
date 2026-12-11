# A map of places in a reply: `Map`, `Spot` and `Anchor` in a UI block

- **PR:** #3677
- **Rules:** 1098 to 1100 added; 267, 268, 270, 271, 274, 275 and 276 amended in place; capability `ui_map` (`CAPS`), no new minor (the minors closed at 273)
- **Deep-gated:** yes (a third party is asked an address, and the device loads map tiles without a tap)

A reply may lay 1 to 6 places out on a map: `Map([Spot(name, address, note?, meta?, url?, phone?, book?, ask?, action?, at?)], title?, Anchor(name, address, at?)?)`. A connection that says `ui_map` draws it as a map with
lettered pins and a card for the spot selected (Call, Website, Book, and a draft of words the person may send, each asking first, nothing sent or booked by a tap); one that does not is sent the block as its plain text in the `message`,
the sync and the deltas (a block still being written is held back until it closes), so it never shows the source of a `Map`.

The coordinates are code's alone. A model writes street addresses; the loop drops any `at` it wrote as it commits the message, and the edge, in lab only, looks each address up (Photon, OpenStreetMap data, from our edge, under no sign
of the person, at most 7 a block within 1.5 s, 60 a day an account, remembered 30 days in the person's own object, never shared) and writes `at` into the committed block. The device never geocodes. The map's style, vector tiles and fonts are served by the
edge's own route (`/v1/map/...`, staging and local only), so no third party sees which area a person looks at; rule 276 says so. The default mode does not teach `Map` and places nothing, and production refuses lab's modes in code.

The component is the first that a capability gates and not a minor: `UiComponentEntry` gains `cap`, and the server's `uiTextFor` takes the connection's capabilities with its minor (`uiTextForMinor` is gone).
