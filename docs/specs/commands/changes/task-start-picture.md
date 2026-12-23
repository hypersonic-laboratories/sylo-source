# A task is started with photos from further back in the chat

- **PR:** #6325
- **Rules:** 82 and 100 (amended in place: one new flag of `sylo task start`; no new rule number, action or code, no wire change, no capability and no client protocol minor)

A task sees the chat's newest photos as a turn does, or, where it reads no chat (a browser task, one that follows a skill), the photos of the message that started it
alone. A photo from further back reached it only as words in its brief.

**`--picture`.** `sylo task start` takes `--picture`, repeated for more: the id of a photo the person attached, as its line in the chat gives it (client protocol change
`photo-line-id`), with or without a `#`. It is a repeated flag like any other, with
the grammar's own bound on one (100 values). Each id is looked up as `sylo chat file` looks one up (rule 104),
so it works where that command does. The start is refused, with nothing started, for:

- an id no attachment has: `not_found`, `No photo of theirs has the id "<id>".`, hint `A photo's line in the chat gives its id.`;
- a file: `invalid_flag_value`, `That attachment is a file, not a photo.`, hint `Leave --picture out and say in the brief: read it with sylo chat file --attachment <id>.`

**What the task reads.** After the chat it reads and before its brief, one message of the person's side: `(Photos the person attached in the chat, given to this task with its
brief: [photo: id <id>], [photo: id <id>].)`, with the photos themselves in that order. A photo the chat above already shows is named there and not sent a second time.
The task's sealed checkpoint keeps the ids, never a byte, so a task that carries on after a restart is shown them again; a photo deleted since reads as gone, as in a turn.
**A task already going for the message.** A start answered by the task its message already has (change `one-ask-one-task`) gives that task its photos: they join the ids its
checkpoint keeps, and a task that is working is handed them at its next step as `sylo task steer` hands words, `From your conversation with them: Photos for this task.` and their ids, with the photos. One that is waiting on the person or a device, or has not begun, is not steered, so its question stands: it sees them as it goes
on. The answer then says `It has the photos you named too.` after `nothing new was started.` A task whose end is written takes none, and the start fails as a steer of it does.

An opened browser (`--open`) reads them once a note makes it a task of its own.

**Security considerations.** Only photos the person attached to their own chat can be named, and only by work that may read their attachments. The bytes go where a turn's
photos go: into the model's request alone, under its zero-retention routing.
