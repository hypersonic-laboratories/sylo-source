# Your Sylo moves the documents it wrote to Trash

- **PR:** #5928
- **Rules:** no new rule number; amends rule 277 in place

Rule 277 deleted a document for good, since documents had no Trash. With the client protocol's change `doc_trash`, a document or picture your Sylo made goes to the Drive's Trash for 30
days like a file, and `sylo doc delete` moves each document the work may revise there through the same step as a device's move to Trash: `Moved to Trash: ` and its line, then
`They can put it back from Trash in their Drive for 30 days.` Where the Drive keeps no Trash, each is deleted for good as before, said as `Deleted for good (this Drive keeps no Trash): `
and its line. A document in Trash is not in the library for your Sylo: `sylo doc list`, `read`, `write --doc` and `delete` do not find it, as `sylo files` does not find a file in Trash
(change `files-trash-unseen`). The person restores it from Trash, or empties Trash, from their devices.
