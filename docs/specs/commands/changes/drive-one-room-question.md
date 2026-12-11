# A full Drive says "Drive", for a file, a document and a picture alike

- **PR:** #3155
- **Rules:** 138 (its row on a full store) and 130 (the refusal words of a download), amended in place; rule 96's `limit_reached` words on a full Library; no new rule number, action or flag, no wire change

Every save that grows the person's Drive (a file, a document, a picture, a thumbnail, an app's saved item) now asks the Drive's one room question, the same one the Drive's bar answers, so a person whose Sylo may go past the plan with a paid balance is refused by none of them while the balance pays, and by all of them when it does not. The words follow: where the Drive is full a save is refused with `The person's Drive is full, so nothing was kept.` (rule 138's row, which said "storage") and a document or picture with `The person's Drive is full.` (the Library's words said "Library"; the hint now names the Drive), and a download's refusal in rule 130 reads `the person's Drive is full`. The 600 items and 256 MiB a person keeps in documents and pictures are unchanged and are asked beside it.

The vector `error-files-save-drive-full` holds the new words of rule 138; `error-files-save-full` keeps the old message as an example of how an error is written.
