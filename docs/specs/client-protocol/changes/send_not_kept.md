# A message the server took and failed to keep is answered, not left pending

- **PR:** #5835
- **Rules:** 15 and 17 amended in place; capability `send_not_kept` (`CAPS`), no new minor and no new rule number; the error code `not_kept`; the vector operation `not_kept`
- **Deep-gated:** no

A `send`, `steer` or `card_answer` the server took and then failed on before its `ack` (its own error, such as a storage write that threw, never a fault of the frame) used to get
nothing: the client kept it pending, the connection stayed open and answered its pings, and the message showed "Still sending" until some later connection resent it.

Now the server answers it. The first time it fails for a `clientMessageId`, it closes the connection with 1011 (rule 15), so the client connects again at once and resends
everything it holds unacknowledged (rule 19). If the resend fails too, the server does not close again: on a connection that speaks `send_not_kept` it answers `error` `not_kept`
carrying the `clientMessageId` (rule 12), and the client shows the message as not sent, with its own way to send it again; a connection that does not speak it is sent nothing in
its place, as before. The server holds the count for its latest 32 ids, in memory only. `not_kept` is never sent for a frame the server refused (`invalid_frame` and the other
checks of rule 7 stay as they are).
