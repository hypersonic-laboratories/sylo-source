# A Sylo at home makes clips through its relay's gateway

- **PR:** #2283
- **Rules:** 203 (amended in place; no new rule number, action or flag, no capability, no client protocol minor; the home spec 1.27 carries the wire)

`sylo video make` was offered at home and always failed `unavailable`, as no gateway made clips. The relay's gateway now makes a clip with the cloud's own clip maker (the home spec's role `video`, rule 27), and the clip is kept in the person's Files, held to the same caps and Sparks, as in the cloud. A home whose relay is below the home spec's 1.27 still answers `unavailable`.

The text of rule 203 that read "it fails with `unavailable` where no key is set, where the Sylo is at home (no gateway makes clips) or where Files are not kept," reads, from this change: "it fails with `unavailable` where no key is set or where Files are not kept (at home the relay's gateway makes the clip with the same maker, the home spec's `video`, rule 27),".
