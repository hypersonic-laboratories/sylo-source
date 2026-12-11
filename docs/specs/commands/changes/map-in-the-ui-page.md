# `sylo ui show` teaches Map in lab

- **PR:** #3677
- **Rules:** 79 amended in place; no new rule, no new flag value on the wire apart from `map` in `--component`'s values (`describe-ui-show` vector updated)
- **Deep-gated:** no

In a loop mode that carries map blocks (lab, staging only), `sylo ui show` lists `Map` among the components and ends with a third example, one `Map` with a skipped argument and no coordinates; `sylo ui show --component map` prints
its rules (2 to 6 real places with street addresses, `Anchor` only when the person named it, no coordinates, walk times or distances, `book` only when the page has a booking page, `@Draft` alone). In the default mode the page is as it was and
`--component map` answers `not_found`. The page stays within 1600 code points.
