# The menu bar says where the Sylo lives

- **PR:** #2963
- **Rules:** none amended; no new rule number, op, frame or code; no client protocol minor and no capability; one new app command, `hands_place` (the app's own IPC, window `main` only); not deep-gated

The Mac's menu bar item shows a line for where the person's Sylo lives: "On Cloud", "On This Computer", or "On" and the name of the computer. The host knows the first two from the head it checked itself (rule 89: no home, or this Mac's own device as the home). It cannot know another computer's name from a head, which lists devices by id alone, so the window tells it what the person calls that computer.

- **`hands_place`.** The page sends `device` (a device id, 16 bytes in base64url) and `name` (1 to 64 characters, no control character, taken from the device list). The host keeps the pair in memory, never on disk and never in a log, and uses it only while the newest head it checked names that same device as the home. For any other device, or before a head is named, or while the Mac is not linked, the menu shows no line. Nothing is opened or sent by it, and a wrong name can only fail to show.
- **The menu's Pause hands and Resume hands… items are gone.** Pausing and its Resume stay in the window (Computer use settings, the activity panel).
- **The activity log lists a picture or file sent to a Claude Code session once.** `code_session_attach` is called once for each part; a part that was held with more parts to come writes no entry, and the last part, or any part that was refused, asked about, stopped or failed, does.
