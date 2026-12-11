# The apps keep the person's unacknowledged messages across a restart

- **PR:** (this PR)
- **Rules:** 19 amended in place; no new rule number, no wire change, no capability, no minor

A message the person wrote with no connection was kept in the app's memory only, so a phone that killed the app, a tab that reloaded or a desktop app that quit before the message went lost it, though the chat had said it would go when the connection was back. An app now keeps every message it hasn't seen acknowledged in its sealed on-device cache (crypto objects spec, rule 199), written the moment it is queued, and its next launch resends each after its first `welcome` under the same `clientMessageId`, which the server acknowledges again and stores once (rule 18). A launch whose cache opens after its sync takes back none the sync already showed stored. Two tabs of one browser share the one copy, and each writes it from what it holds, so the tab that writes last decides it: a tab can still leave another's unsent message out of it, as before. One written more than a day before is not resent by itself: the chat shows it not sent, for the person to send again (under the same id) or delete; a card's answer that old is dropped, since its card has gone. A voice take (rule 527) is still held in memory only. The words held before a chat has linked are kept the same way. A ghost chat's messages (rule 1127) are never in that queue and are never kept.

Nothing about the frames changes.
