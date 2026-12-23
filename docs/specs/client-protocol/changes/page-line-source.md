# The line of an attached web page says how its markup is read

- **PR:** #6325
- **Rules:** 561 (amended in place; no new rule number, no capability and no client protocol minor; the wire is unchanged)

What the model reads for a file named `.html` or `.htm` also says how to read it as it was written (commands change `chat-file-source`). After its words, it is the line
`[A web page, and these are its words alone; its markup and CSS with: sylo chat file --attachment <id> --source]`; an older one, which is a line with the command that reads
its words, has `; its markup and CSS with: sylo chat file --attachment <id> --source` before the closing bracket. The words themselves are unchanged.
