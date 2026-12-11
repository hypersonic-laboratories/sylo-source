# Your Sylo moves the person's files to Trash and deletes the documents it wrote

- **PR:** #5673
- **Rules:** 276 and 277 added; 95 and 133 amended in place

Rules 95 and 133 said no action deletes a document or a file, and that deleting is the person's, on a device: asked to delete a file or a document, your
Sylo could only say it had no way to. Rule 276: `sylo files trash --file <id>` (up to 50) moves each file the work reaches to the person's Trash, through the
same step as a device's move to Trash, where it waits 30 days and can be put back; where the host keeps no Trash, each is deleted for good, as a device's
delete is there. Rule 277: `sylo doc delete --doc <id>` (up to 30) deletes each document the work may revise, through the same step as a device's
`artifact_delete`; documents have no Trash yet, so it is for good. Both are `write`, wait for no approval, print one fact line per id (`Not found: #<id>` for
an id the work does not reach, the same words as for one that does not exist), and fail `not_found` only when no id was found. The security considerations
for documents and the person's files say the same.
