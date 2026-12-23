# The line of a photo gives its id to the model

- **PR:** #6325
- **Rules:** 560 and 563 (amended in place; no new rule number, no capability and no client protocol minor; the wire is unchanged)

The line the model reads for a photo is `[photo: name, WxH, id <id>]`, and `[earlier photo: name, WxH, id <id>, not shown again]` for one that is no longer shown. The id is
the attachment's (rule 547), as a file's line has always given it. It is what `sylo task start --picture` (commands change `task-start-picture`) and `sylo image make --from`
name a photo by: before this, a photo's line named nothing a command could take.

A task is shown the photos it was started with (rule 563), beside those of the chat it reads.
