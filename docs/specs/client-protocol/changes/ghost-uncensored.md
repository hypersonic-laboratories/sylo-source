# A temporary chat answers from the Uncensored model when the person chose it

- **PR:** #5578
- **Rules:** 1127 amended in place (`ghost_send` takes an optional `uncensored`); no new rule, capability or minor
- **Deep-gated:** yes (the Uncensored boundary and the spend path)

The Uncensored toggle in a new side chat's header also shows while its temporary chat is open, but a temporary chat is not a thread the server can fix to Uncensored
(`uncensored_chat` names a thread), so its replies came from the turn model whatever the toggle showed. `ghost_send` now carries `uncensored: true` when the toggle is on
at the ghost's first message, on every send of that ghost. The server asks the Uncensored boundary for the model on each message (the same gates, region and day as a
fixed chat's turn) and gives that ghost's turn the model, with a last prompt line saying what the person chose; where the boundary refuses, the reply fails and the devices
are told why, as for a fixed chat. The flag is sent only by a connection that speaks `uncensored`, and an `uncensored` not sent changes nothing.
