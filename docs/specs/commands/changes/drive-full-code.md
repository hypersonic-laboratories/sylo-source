# A full Drive is `drive_full`, a code of its own

- **PR:** #3163
- **Rules:** 138 (its row on a full Drive) and the error table, amended in place; the new code `drive_full`; no new rule number, action or flag, no wire change

A save the Drive has no room for is refused with the code `drive_full` and not `limit_reached`: a file (`sylo files save`, `--take`), a document and a picture. The words are the ones change `drive-one-room-question` gave (`The person's Drive is full, so nothing was kept.` for a file, `The person's Drive is full.` for a document or a picture). A count limit (the 5 new documents a turn, a task's files) and a size limit stay `limit_reached`. A model that read `limit_reached` as "wait or do less" now reads `drive_full` as "the person has to make room": the hint says so.

The edge makes the refusal in one place (`apps/edge/src/files/storage-refusal.ts`) and the words are written from it, so no desk or screen keeps words of its own for a full Drive.

The vector `error-files-save-drive-full` (its code moves from `limit_reached` in this change; it was added a day earlier in change `drive-one-room-question` and nothing passes on its old code) holds the file refusal under the new code.
