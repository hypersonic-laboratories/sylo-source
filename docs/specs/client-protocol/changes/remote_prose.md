# Remote shows what Claude Code says with its lines

- **PR:** #2238
- **Rules:** 844 and the `remote_lines` table amended in place; capability `remote_prose` (`CAPS`), no new minor and no new rule number; device-host spec change `host-prose-lines` (rule 45); deep-gated

A `remote_lines` line may be as long as 12000 code points (it was 2000) on a connection that speaks `remote_prose`, and U+2028 in the text of a `says:` or `you said:` block is a line break the program or the person wrote: the host writes each such break so, because a block never holds a line feed (device-host spec, rule 45).
A client turns U+2028 back into a line feed in that text only, after it has split the line into blocks and read each one's prefix, so a break never makes a block.
A connection that does not say `remote_prose` is sent each U+2028 as a space and no line longer than 2000 code points, cut at a space with `…`: the lines are cut and none is dropped, so the cursor and `more` stay right.
The edge's own per-line limit is a page's whole size (12000), so the first line of a page always fits and a read never sticks; the sum of the lines stays at 12000.
An older edge passes U+2028 through and cuts at 2000, and an older host sends flat words, so a new client reads both as before.
