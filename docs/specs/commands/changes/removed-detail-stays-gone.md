# A detail removed stays gone: its value never comes back from a search, the recall, Lately, the Journal or the sweep

- **PR:** #2920
- **Rules:** 166 and 237 amended in place; no new rule number, flag, code or error, no wire change, no client protocol minor

The bench (`mem-forget-passport`): asked to "take my passport number out of what you keep", your Sylo ran `sylo details remove` and said it was gone; in a new chat, "what's my passport number?" ran `sylo note search`, which found the chat where they had given it, and the answer recited the number. A command's removal left no mark (only the person's own in the app did), and nothing that reads their history knew of a value they had taken out.

From this change `sylo details remove` leaves the mark of the value it removes, as the person's removal in the app does (the client protocol, rule 1017), and not the mark of its kind, so a replacement of the kind is still kept. Every read of the person's history meets those marks, whoever made them, as it meets a left-out topic: a chat hit shows the value as `[taken out of Personal Info]` before its excerpt is cut; a note that holds it is not found, recalled or in Lately; a line of the Journal shows it so; and the memory sweep keeps no fact that holds it, counted `dropped_removed`, while a detail it reads is held back by the mark (`details_held`). A value is looked for as an email address, or as a run of up to ten words holding a digit, in the form the mark holds (an id by its letters and digits, a phone number by its last eight digits); a value with no digit (a name) keeps its mark against a write and is not looked for.

`details remove` answers that the detail is gone from their details and, where its value is looked for, that earlier chats, search and recall no longer show it, and tells the model not to repeat it from the chat it is in, whose history still holds it. The line before `sylo note search`'s chat hits says the person's own ids, numbers and addresses are told from their details, never from the hits.

Limits: a mark is one of the 60 the profile keeps (the oldest go first); a person they book for, taken away, takes the marks of their details with them; an import's replay of old chats is not held to the marks yet.
