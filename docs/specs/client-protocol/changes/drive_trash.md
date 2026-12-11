# Trash: deleted Drive items are kept 30 days and can be restored

- **PR:** #4422
- **Rules:** capability `drive_trash` (`CAPS`), no new minor and no new rule number; amends rules 771, 775, 778 and 780 and the changes `drive_folders` and `drive_locked` in place
- **Deep-gated:** yes (deletion, and what the object keeps in the clear beside sealed records)

A delete the person makes in the Drive is a move to Trash, kept 30 days (`TRASH_DAYS`), restorable from any device. The state is the object's, so it is the same on every device and survives the
app closing. With the capability `drive_trash`, from a full device (a browser is refused `device_required`, rule 779):

- **In Trash is a sealed state.** Trashing rewrites the item's record in place under `files`, as a rename does, so the backend sees one new version of an opaque record. A file's record is
  version 3 (version 2 plus `trashed: {at}`, in ms), a folder's version 2 (version 1 plus `trashed: {at}`), and a locked item's outer form version 2 (`trashed` in the outer form, never in `sealed`).
  Each is written only while the item is trashed; a restore writes version 2 (file), 1 (folder) and 1 (locked) again, so an older reader fails to read exactly the trashed records and shows them
  nowhere. Only the trash root carries `trashed`; a file keeps its `folder` and a folder its `parent`, and what is under a trashed folder is in Trash by ancestry.
- **In the clear in the object's storage** is one nullable `trashed` column (ms) on a trash root's row, beside the id, the time, the size and where it stands (rule 771): a time and a state, never
  a name, a parent or a folder. It is a cache of the sealed `trashed`, refilled when the object rebuilds its working copy from the backend.
- `items_trash {opId, items}` (1 to 500 files and folders, all or nothing; all locked or none; an app's own files are `invalid`; an item already in Trash or under a trashed folder is `not_found`)
  and `items_restore {opId, items}` (1 to 500 trash roots to the `folder` or `parent` they were in when it is live, otherwise to the top, a name taken meanwhile getting " (2)", " (3)" as a move
  does, `files_result.name` for one item; an item not in Trash is `not_found`). Each is answered by one `files_result`, counts toward the person's ops (rule 776) and is ordered with the other
  Drive writes. The server sets the time; a client never sends it. A trashed item frees its name in its folder.
- `files_list {requestId, folder: "trash", cursor?}` lists the trash roots that are not locked, newest trashed first, each carrying `trashed`; the first page's `folders` holds the folder roots as
  nodes with `trashed` and `count`. There is no listing inside a trashed folder: a folder is restored to be opened. The ordinary list never holds a trashed item or anything under one.
- `trash_empty {opId, locked?: true}` deletes every trash root for good, the plain ones, or with `locked` the locked ones, through the delete journal. It is never held for room (rule 780).
- `items_delete` and `file_delete`, on a connection that said `drive_trash`, take trash roots only; a live item is refused `invalid` and nothing is deleted. A connection without the capability
  keeps rule 778 as written.
- `file` and `folder` carry `trashed` (ms) for a connection that said the capability: a trash is told as a `file` or `folder` with `trashed`, a restore as one without. A connection that did not say it
  is sent `file_gone` or `folder_gone` at a trash and `file` or `folder` at a restore, and no list of its holds a trashed item. `locked_page` items carry `trashed` when set, for a connection that
  said it, and a trashed locked item is left out of the page for one that did not.
- `usage` gains `trash`, the bytes of what is in Trash (plain and locked, subtrees included), part of `used` and of its classes and not a part of its own, so `parts` still adds up to `used`. Trash
  counts toward the plan and toward overage Sparks.
- **The 30 days.** An item is due when `trashed + 30 days <= now`. The sweep needs no key, no intent and no session and makes no paid call: it reads the clear column on the object's alarm (and at
  the start of every `files` key arrival and every `files_list`), writes each due root into the delete journal, clears the column and tells every connection `file_gone` or `folder_gone`. Gone from
  every list on day 30; its sealed bytes leave the backend the next time one of the person's devices gives keys, as every Drive delete already waits for them.
- **Locked's Trash stays inside Locked.** The main Trash never lists, counts as items or empties a locked item; Locked's own screen lists, restores and empties them. Trash and restore of a locked
  item need no key and touch only the outer form.
- Your Sylo (the model) never sees Trash: the commands spec's change `files-trash-unseen`.
- Served on staging and locally only: production does not say the capability in `welcome.caps`.
