# Remote sends a picture with no words

- **PR:** #2721
- **Rules:** 844 and the `remote_send` table row (member `text`) amended in place; capability `remote_attach_alone` (`CAPS`), no new minor and no new rule number; deep-gated

`remote_send` may carry `attachments` and an empty `text`, from a connection that says `remote_attach_alone`. The frame schema takes an empty `text` only with `attachments` (a `remote_send` with neither is `invalid_frame`, and a `remote_start` always needs words), and a connection that did not say the capability is refused `invalid_frame` for an empty `text`.
The computer stays as it is and still refuses empty words, so the server gives it one fixed line when the person sent none: `See what I attached.` (`ATTACHED_ALONE`, `remote-said.ts`). The server hands the computer the lead like any other words, and the person's app settles its own row of pictures by the line the computer writes (the lead and the note). The server never logs the words.
The transcript line the computer writes is then that lead followed by the note about the files. `withoutNote` takes the lead off with the note only when the line is exactly the lead and the whole or cut note, and returns any other line whole, so a person's own words never lose a piece. A thread the person's app reopens shows such a line as a quiet bubble naming the number of attachments, never the lead.
