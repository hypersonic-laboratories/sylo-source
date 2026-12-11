# `sylo web places` says where it searched, and what hours are

- **PR:** #5752
- **Rules:** 244 amended in place (in change `web-places`); no new flag, code or operation, no wire change, no client protocol minor or capability; not deep-gated

A search with `--near` left out looked around the person's own place and said nothing of it, so a reply for a day they will be in another city read
that place's results as the answer. The answer now opens with where it searched, "Near <place>:", and adds ", their own place (--near was left out)"
when it was; the empty answer opens the same way. The `--near` flag's description adds that for a day they'll be elsewhere it is the city they'll be in.
A place's hours sat beside each result with nothing saying what they were, and a booking ask read them as a free table: when any place shows hours,
the list is followed by "Hours say when a place is open, not that a table is free: a table and its times show on its booking page." `Places.find`
answers `{near, own, places}` in place of the list alone.
