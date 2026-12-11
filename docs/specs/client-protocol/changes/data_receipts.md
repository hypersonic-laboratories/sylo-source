# A message of the person's carries its own receipt

- **PR:** #4122
- **Rules:** rule 1086 (the blocks of a session stream) amended in place; capability `data_receipts` (`CAPS`), no new minor, frame or rule number; device-host change `host-sessions-are-claudes`; deep-gated

A block of role `user` in a `data_blocks` frame may carry `receipt`: `sent` (the computer's write returned), `delivered` (the transcript holds the message) or `read` (the program took it up). The computer works it out from the transcript and its own record of the write, and sends the block again, under the same `id`, as it advances; a device merges by `id` as it does for any block, so the receipt moves forward and never back. It is never on a block of another role.
The server relays a block whole. To a connection that did not say `data_receipts` it is sent without `receipt` (`lowerDataFrame` in `data-plane.ts`, applied where the server writes a data frame to a device): a strict reader would refuse the block, and the connection loses nothing it could show.
