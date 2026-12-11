# A note removed in the app takes the chat it was said in out of the server's reads

- **PR:** #2950
- **Rules:** 144 amended in place; no frame, member, code or minor changes

A `notes_remove` with `notes` also keeps, sealed and server-side, the turns each removed note was said in: the message the turn that kept it answered and the messages its sources point at, by seq and thread, never a word. From then on no search of the chats, read of the Journal or memory sweep of the server's reads those messages, nor your Sylo's replies to them up to the person's next message in that thread, so the fact doesn't come back from where it was said. A `note_restore` in the note's ten minutes reads them again. The messages stay in the transcript: every client lists and shows them as before, and the person may delete them (rules 643 to 648). Nothing on the wire changes.
