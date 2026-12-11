# A Sylo on the person's computer keeps what its disk holds

- **PR:** #2310
- **Rules:** 430, 551 and 913 amended in place (no new rule number, no wire change, no new capability, no client protocol minor)

A Sylo that lives on the person's computer holds them to none of the totals of what they keep: not the 250 MiB of attachments kept for a person (rule
551), and not the Library's 600 documents and pictures or its 256 MiB of body (rules 430 and 913). Its disk is the limit there, as the home spec's rule
36 says of its record store, so an attachment or a document a cloud Sylo refuses `quota` or as a full Library is kept. A file's 10 MiB, a message's 6
attachments, a document's 1 MiB and what one turn or task may make and keep stay as they are in both places. Nothing on the wire changes: a client still
reads the same frames and codes.
