# What the person looks at is shown as written; what your Sylo reads is masked

- **PR:** #4153
- **Rules:** 116 (item 3), 117, 121 (item 2) and 123 amended in place; no new rule number, op, frame, code or vector case beyond the preview text cases below

The host no longer masks what only the person looks at, on their own devices: the blocks of a session's transcript stream (a message, a tool's input and result, a diff, a file's title), a session's title in the list, the names `code_folders` and `code_folder_list` give, and a file's text in a preview are given as written, so a commit id, a URL or a token the person's own program printed shows as it is. What your Sylo reads of a session (`code_session_read`, `code_events`, the digest, a notification, the activity line, the folders in `code_sessions`) is masked as rule 13 says, unchanged.

- **Rule 116, item 3.** A text is handed out as written, whatever the file is called. A PDF's page text, an Office file's words and a picture's parts keep the handling the rule describes for them.
- **Rule 117.** The names are given as the host read them; a folder a name of which rule 13 would have changed is listed.
- **Rule 121, item 2.** No masking on a block of the data plane. The edge never reads a block's text.
- **Rule 123.** A name rule 13 would change is listed as it is.
- **At the edge.** Where the edge puts a folder's name or the first line of a host's answer in front of your Sylo (the op ledger's rows, the folders a name in the person's words may mean), it masks it there, once (`forModel` in `apps/edge/src/remote.ts`).

Vectors: `preview_content` cases `preview-content-text-any-name`, `preview-content-key-in-text-any-name`, `preview-content-pdf-named-as-picture-is-text` and `preview-content-words-under-a-document-name-are-text` now expect the text as written.
