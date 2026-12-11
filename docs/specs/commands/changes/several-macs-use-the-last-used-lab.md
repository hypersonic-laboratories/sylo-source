# In lab, with several Macs online and none named, Sylo uses the one the person used last instead of asking which

- **PR:** this one
- **Rules:** none new (the `several_macs` code is unchanged; no wire change, no client protocol minor, no capability; not deep-gated)

Before, a command for the person's Mac, made when two or more of their Macs were online and the work had chosen none, failed with `several_macs` and the hint told the model to ask the person which. Now, where a loop mode is in effect (staging's lab), the edge sends it to the Mac the person used last: the last Mac any work chose or called (kept as an id beside the picks), and with none kept or that one away, the online Mac that connected most recently. It becomes the work's choice, so later calls go the same way and `sylo mac use --mac <id>` still switches.

Which Mac is said apart from the Mac's answer. `HostDone.picked` (`{ id, name? }`, set only on the call that made the pick) is printed by `sylo mac` as one line above the content line: `Went to “Bison” (id ...), the Mac the person used last. sylo mac use --mac <id> switches.` The Mac's text is laid out exactly as it came, so ops that read it whole (`files_read_bytes`, paged results) are not touched. `sylo mac status` marks that Mac `used last` (`HostView.lastUsed`) and says commands go to it unless one is chosen, instead of asking which.

The default mode, which production runs, passes no option: it behaves and words everything as before and keeps no last-used id. A name, an id or "this" the person gave still chooses that Mac. `SEVERAL_HINT` in `packages/loop/src/hosts.ts` is not changed: the lab path never reaches it (the edge's `pickingHands` chooses before `Hosts` is asked), so the default wording stands.

The floor is unchanged. The pick comes only from the person's own Macs and their own past use, never from content; nothing new reaches a private network or a local file. Commands that read a Mac's answer without `sylo mac` (`sylo probe`, `sylo computer`, `files-share`) get the same pick but print no line; `sylo mac status` shows it as the run's choice.
