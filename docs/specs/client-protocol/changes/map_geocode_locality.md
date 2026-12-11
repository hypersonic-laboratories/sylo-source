# A map's lookups are held to where the block is

- **PR:** #3813
- **Rules:** 1098 amended in place
- **Deep-gated:** no

A spot's address that names no locality ("700 Columbus Ave") is asked with the block's own: the anchor's locality, else the first spot's that names one, else the place the person set or
their notes state (never their device's time zone, whose city names a region). Where a pin of the block is already known, the anchor's or else a spot's, every lookup is biased toward it and
takes the match nearest it. A best match that is a neighbourhood or a town is no pin, nor is a stop listed below it. Nothing on the wire changes.
