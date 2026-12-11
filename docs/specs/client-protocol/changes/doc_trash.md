# Trash for documents and pictures: kept 30 days and restorable, as files are

- **PR:** #5928
- **Rules:** capability `doc_trash` (`CAPS`), no new minor and no new rule number; amends rule 439 and the change `drive_trash` in place; `MAX_HELLO_CAPS` 128 to 160
- **Deep-gated:** yes (deletion, and what the object keeps in the clear beside sealed records)

A delete the person makes of a document or picture your Sylo made (rules 427 to 446, 910) is a move to the Drive's Trash, kept 30 days (`TRASH_DAYS`) and restorable from any device, as a file's
delete is under `drive_trash`. With the capability `doc_trash`, which a connection says beside `drive_trash`, from a full device:

- **In Trash is a sealed state.** Trashing rewrites the document's words record in place (scope `core`, kind `artifact`) at the next rev: version 2, version 1 plus `trashed: {at}` (ms),
  written only while it is in Trash; a restore writes version 1 again. The body, the document's `version` and `changedAt` do not change, so it comes back to its place.
- **In the clear in the object's storage** is one nullable `trashed` column (ms) on the document's row: a time, never a word. It is a cache of the sealed `trashed`; documents have no rebuild
  from the backend, so each read of the words that finds the two apart sets the column to what the words say.
- `items_trash` and `items_restore` take `docs`, 1 to 500 ids of documents and pictures, beside `items` (an id of theirs can't be told from a file's), and `items` may then be empty: 1 to 500 of
  both together, all or none, each answered by one `files_result`. A document already in Trash (for a trash) or not in it (for a restore) is `not_found`; `docs` beside locked items is `invalid`.
  A frame naming `docs` from a connection that did not say `doc_trash` is `invalid_frame`. `trash_empty` (not `locked`) also deletes every document in Trash for good, by the
  clear mark with no `core` key as the sweep does; its `files_result` answers for the files, and a document that could not be deleted is sent again as `artifact` with `trashed`.
- `files_list {folder: "trash"}`: the first page's `docs` holds the documents and pictures in Trash that fit beside the files and folders, newest trashed first, each an `ArtifactRef` carrying
  `trashed`; the rest follow as `artifact` frames carrying `trashed`.
- `ArtifactRef.trashed` (ms) marks one in Trash. A trash is told to every connection as `artifact` with `trashed`, a restore as `artifact` without it. The library's list (`artifacts_list`) and
  the cards under messages leave a document in Trash out, so a card in the thread shows it gone until it is restored; `artifact_get` still reads it, so Trash can open it.
- `artifact_delete`, on a connection that said `doc_trash` and where the Drive keeps a Trash, takes only a document in Trash; one out of it is refused with the new code `invalid` and nothing is
  deleted. `artifact_keep` of one in Trash is `not_found`. A connection without the capability keeps rule 439 as written.
- **For a connection that did not say it**, `artifact` with `trashed` is sent as `artifact_gone`, `artifacts_page` leaves those in Trash out, `files_page` carries no `docs`, an
  `artifact_result` code `invalid` reads `not_found`, and an `artifact_get` of a document in Trash is answered `artifact_gone` and `artifact_body` with `not_found`.
- `usage.trash` adds the bytes of the documents in Trash, for a connection that said it.
- **The 30 days.** A document is due when `trashed + 30 days <= now`. The sweep reads the clear column on the object's alarm (the same "trash" step as the files), needs no key, intent or
  session, and deletes each due document as a device's delete does (rule 439), at most 50 a pass, asking for the alarm again no sooner than a minute on: its thumbnail goes, every connection is told `artifact_gone`, and debug traces are forgotten.
- Your Sylo (the model) never sees a document in Trash: the commands spec's change `doc-trash`.
- Served where `drive_trash` is (staging and locally): production does not say the capability in `welcome.caps`.

A hello may now name 160 capabilities (it was 128: with `doc_trash` the advertised names left fewer than ten places spare, the headroom `caps-codec.test.ts` keeps so merged lanes never push a hello over the limit). The limit is `MAX_HELLO_CAPS`; a connection's settled names are kept as indices, so the attachment's 2 KiB still holds the 160 with the longest places (`caps-wire.test.ts`). An edge published before this change refuses a hello of more than 128 names, which no build sends yet.
