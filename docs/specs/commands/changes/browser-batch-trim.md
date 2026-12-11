# A browser task keeps its pages and pictures until a batch trim

- **PR:** #2241
- **Rules:** 83 and 84 (their sentences on what a task keeps whole, amended in place; no new rule number, action or flag, no wire change, no client protocol minor)

A browser task reads every page its commands answered with, and every picture a `look` showed, whole until together they come to 100,000 characters, a picture counting as 6,000. Then the oldest are cut in one go until what is held comes to 40,000: a page to its action line, title and address, and a picture to a line saying it was left out. The newest step's pages and picture, and every page the last step's commands answered with, are always whole. A call between two cuts reads what the call before it read, with the new step added, so the model's cache holds; before this change the cut moved one page back on every call and a picture was dropped at every look. The task's checkpoint keeps the same cut, so a task carried on after a restart reads what it read before.

This replaces rule 83's "only the newest picture of a task is kept whole" and rule 84's "the last three pages its commands answered with whole, while together they come to 40,000 characters".
