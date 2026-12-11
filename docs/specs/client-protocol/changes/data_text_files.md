# A text file a session holds is a chip a device can open

- **PR:** #4275
- **Rules:** none taken. Capability `data_text_files` (`CAPS`), no new minor, frame or rule number; `text/plain` joins `dataMediaTypes`.
- **Why.** A text file the person sends with their words (`[attached file: NAME]` in a transcript, or a note-listed file of a session) was drawn by the computer as a file chip with no way to carry
  it, then dropped for a notice that read "This session attached a file Sylo cannot show here".
- **What.** A `file` block, or a block's `attachments`, may name `mediaType: "text/plain"`, with a `ref` the computer serves through `remote_blob` (or a data URL). A device draws it with its own
  file chip and opens it as text.
- **Older devices.** To a connection that did not say `data_text_files` the server lowers the block where it writes a data frame to a device (`lowerDataFrame`): a file block is a notice naming the
  file ("note.txt, a text file"), never its words, and a text file among a block's `attachments` is left out.
- **Never a permission.** The bytes travel as any picture's or PDF's do, in memory, through the same relay.
