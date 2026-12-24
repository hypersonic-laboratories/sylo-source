# A refused delete is made again for every record

- **PR:** #6339
- **Rules:** 40

What your Sylo's outbox does with a `version_conflict` changes; the wire does not. It gave up a delete whose version did not follow, for every record but the kinds rule 40 names, so a record taken back while the put before it had
never arrived stayed at the backend. It now makes any record's delete again under the version after the one answered, and ends it as rule 40 says: at version 0, or at a version the delete did follow. A song's `track`
and a `playlist` that are refused are put again as your Sylo holds them, so a song that comes out of Locked reaches the backend whatever was sent before.

One the backend refuses again, for another version each time, goes in a changeset of its own after everything else, and named again there it waits on its own, longer each time (15 seconds, then 30, 60 and 120): it is never
dropped for that, and holds up no other record's change, which goes at the ordinary pace meanwhile. A later change of the same record waits behind it. While one of `conversation` or `core` waits so, the history lags.
