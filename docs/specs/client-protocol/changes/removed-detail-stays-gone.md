# A value your Sylo removes from Personal Info is marked as the person's removal is

- **PR:** #2920
- **Rules:** 1017 amended in place; no frame, member, code or minor changes

A removal by `sylo details remove` (the commands spec, rule 166) leaves the mark of the removed detail's value in the profile's `gone`, as a removal in the app does, and no mark of its kind, so a new detail of the kind is still kept. The marks of values are also what keeps a value out of the reads of the person's history (a chat hit, a note, the recall, Lately, the Journal, the memory sweep): each stretch of a text that could be a value is tried under each mark's own key and shown as taken out. The marks stay as they were: sealed with the profile, never sent to a client, a salted digest and never a value.
