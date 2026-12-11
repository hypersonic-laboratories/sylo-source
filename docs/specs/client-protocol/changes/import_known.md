# A history import says how many of its messages were already brought in

- **PR:** #2447
- **Rules:** none new; capability `import_known` (`CAPS`), no new minor and no new rule number; not deep-gated

A history import (change `history_import`) can hold messages an earlier import of the same person had already read. The server reads those no more, and its `extraction.history` now says how many they are, so a device can tell "already there" from "new" and shows a re-import for what it is.

On a connection that said `import_known`, `extraction.history` may hold two more optional members:

- `known`: how many of the history's `messages` an earlier import had already read, 0 to 4000000. They count in `read` (they are done when the reading begins), so `known <= read <= messages`.
- `knownAt`: the time, in milliseconds since the epoch, the earliest of those messages was brought in. It is present exactly when `known` is above 0.

Both are counts and a time, never a word of the history (rule 465). A history that reads nothing known has neither member. Facts and messages are separate counts and are never added together.

A connection that did not say `import_known` is sent `extraction.history` without `known` and `knownAt`, and `read` as it is. A frame that holds `known` above `read`, or `knownAt` without `known` above 0, or `known` of 0 with `knownAt`, is refused by the schema.

The type is `HistoryProgress` in `packages/protocol/src/client/frames.ts`, lowered by `CAP_LOWERINGS`, and carried by `HistoryExtraction` in `packages/loop/src/sources.ts`.
