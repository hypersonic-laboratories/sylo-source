# The week's Sparks name the songs

- **PR:** #5041
- **Rules:** 931 amended in place; capability `sparks_music` (`CAPS`), no new minor
- **Deep-gated:** no

The week's Sparks breakdown (rule 931) is a fixed set of categories. Songs your Sylo makes are booked under a new one, `music`, so the person's own week shows what they went on.

**The category.** A `sparks` frame's `breakdown` may carry a row `music` for a connection that said `sparks_music`. For any other connection the row is told as `other`, folded into its `other` row if it has one, the rows kept largest first, and the total unchanged.

**Booking.** The edge books a song under `music` only; the desk that makes songs is handed that one category and never the ledger.
