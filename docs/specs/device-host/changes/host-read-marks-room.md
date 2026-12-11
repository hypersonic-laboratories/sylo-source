# A full table of read marks holds a work only until the lost mark would have lapsed

- **Rules:** 26 amended in place (the host's memory of which works read outside content); no new rule number, op, argument, code or vector; no client protocol minor

The host keeps a mark for each work that read outside content, for six hours, in a table of at most 4096. Remote's lists and reads each mark a work of their own (about twelve hundred an
hour on a busy computer), so the table filled within the lapse, and each mark made after that let go of the oldest and counted every work as having read for six hours from then. A table
that stays full therefore held every call the rail holds for good: a rename (`code_session_name`, `code_session_title`) and a send answered `held` whatever the work had done.

The table now holds 16384 marks (and reads back a file of up to 4 MiB). When it is full, marks that have lapsed go first; else the oldest goes and no work counts as clean only until that
mark would have lapsed (its own mark's time plus six hours), not six hours from the day it was let go. What a lost mark could have been is still never read as clean.
