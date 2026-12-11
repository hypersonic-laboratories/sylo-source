# A move back puts a record back above a move's deletion the computer never saw

- **PR:** #3225
- **Rules:** 996 and 997 amended in place (no new rule number, no wire change, no capability, no client protocol minor); backend API rule 172 (1.48)
  beside it
- **Deep-gated:** yes

A move back put each record back at the version its envelope names, and the backend refused it `version_conflict` when that version was below a
move's deletion it didn't match. That happens when a record's history forked: a move in deleted the backend's copy (keeping its moved marks), the
Sylo came back to the cloud with nothing of that record (a move without the computer that took no package), and on a later move in the computer, not
holding it, wrote it afresh from version 1. The computer then held the record's newest content under a version the backend had already used, so the
record was set aside, tried again every hour, refused the same way every time, and the computer kept its copy for good while no move home could start.

The backend's answer now names the version it conflicts with (backend API rule 172, from 1.48). For that refusal alone the server opens the computer's
envelope at its own address and version, authenticated, with the keys of a device's own intent naming its scope, seals the same content
authenticated to the scope's current epoch at the version after the deletion, and puts it back, once in a pass. A record it can't open so, or with no
such keys now, is set aside as before, and every other refusal is handled as before. The content the earlier move deleted, which only the backend's
moved marks still described and no route serves, goes with the marks as the record is put back, as for any record put back.

A device's own write can still land first: once the head names the cloud, a device that reads the devices list finds no live record where the move's
deletion stands, and a write it makes there (its own record with its label alone, after a `version_conflict` at the version after the backend's)
is live before the put-back reaches it, which then answers `not_moved`, and the computer's version goes. A device now holds every changeset of a
scope a move back puts back while the cloud's last steps (`home_back_progress`) on its open connection say `importing` or `putting_back` with no
`asked` and no `retrying`, for at most two minutes after the last such word; the hold ends with the connection and at the next one's welcome until
its sync says it again. It keeps what it meant to write and writes it after (rule 997). No device writes a record from fewer facts over one with a
history: a rename or the computer a desktop reports goes over what the record says when read again (taken as it is when it says it already); and
while a move back may still bring back what a move deleted (the steps say `importing` or `putting_back`, or they or `home_back` count records left
or set aside), a device writes nothing over a deletion it can't read: its own record is taken as it is and a rename waits. Once none may, a deletion
is written over as before, so an ordinary delete never leaves a device without its own record.

The reseal never stops a move back: a `version` whose next isn't a safe integer, or any failure of the sealing, sets the record aside as before.

**A known limit** (rule 996): a client that didn't hear the move back's steps, an older app or a device with no connection open, may still write a
record over a move's deletion in the window before the put-back reaches it. The backend then holds it newer (`not_moved`) and the computer's version
of that record is let go; no sealing again can cover it.
