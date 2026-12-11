# Messages go again when keys may have come, and a waiting client asks the server itself

- **PR:** #5757
- **Rules:** client protocol 19 and 44 amended in place; no new rule number, no wire change, no capability, no minor

A sealed server without keys answers a `send` that names the message it replies to, a `send` with attachments, and a code awaited, with nothing: it asks
the devices for a session and the client is to send it again when keys may have come (rules 548, 640 and 744). The client resent its unacknowledged
messages only after the `welcome` of a new connection, so such a message stayed "sending" until the connection happened to be replaced. Now, on an open
connection, it sends each again under the same `clientMessageId` after a `session` it sent for a `rekey`, when the message went before that `session`, and
when the server wakes, when the message went with no `session` of this device's ahead of it on the connection. A message the server took meanwhile is only
acknowledged again (rule 18).

The exact `ping` is answered by the runtime without the server (rule 44), so a connection the server no longer took frames from looked alive. A client
that waits on the server (a message not acknowledged, a reply streamed or thought out, a task running) and has heard nothing from it for 15 seconds now
sends the exact `ping` with a `ping` in another spelling behind it (the barrier the sync already uses, rule 48). The first `pong` says the link is there;
the second, or any frame of the server's, says the server still takes the connection's frames. With no second answer within 20 seconds the client gives
the connection up and connects again, and the new connection's `welcome` and sync send what waited and carry what was missed (rules 19 to 23).

Nothing about the frames changes.
