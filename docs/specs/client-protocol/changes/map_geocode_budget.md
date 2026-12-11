# A map's lookups get 6 s and one retry

- **PR:** #3812
- **Rules:** 1098 amended in place
- **Deep-gated:** no

The edge's lookups for a `Map` block now share a 6 s budget, up from 1.5 s, and an address the service turns away as busy (429 or 5xx) is asked once more within it. The retry is a request of its own: it asks the account's day and
takes from the feature's daily cap like the first. Nothing on the wire changes; a block whose lookups don't finish in time is committed with the pins it has.
