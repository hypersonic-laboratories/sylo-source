# `sylo bundle glyphs` finds the glyph an app names (lab only)

- **PR:** #3673
- **Rules:** 242 amended in place; no new rule number, no new minor.

242 gains one more reader. `sylo bundle glyphs --words` (gate `read`) answers the ids of the nav glyph pack (the bundle spec, rule 47) that fit the words, the closest first, each with its category; with no words it lists every id by category. An app names one in `app.glyph`. Like `sylo bundle template` it reads only this build's own list, so work that read outside content may run it.
