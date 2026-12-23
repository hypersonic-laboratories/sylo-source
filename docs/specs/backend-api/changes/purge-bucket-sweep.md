# The purge removes what the bucket still holds of a deleted user that no row names

- **PR:** #6314
- **Rules:** 121, 123 and 125 amended in place (no new rule number, route, member or error code; the vectors are unchanged and the vector file stays at 1.76)

Once a user's rows are gone (rule 121, step 3), the backend lists the bucket under `<user id>/`, the start of every one of that user's object names,
and removes every object it finds. The transaction that deletes the user records that the sweep is due, and the record goes once nothing is left, so
the step reads only users who are already deleted; it matches the whole id and its slash, so an id that begins like the purged one's is never touched.
The edge's wipe (step 4) and the sweep (step 5) each have their own record and never wait on each other. A listing or a delete the bucket fails ends
the step for that pass; the next starts with the users not tried yet, then the one longest since its last try. It takes the place of step 3's last
removal, of blobs uploaded since step 2, which was not tried again when the bucket failed it.

Why: an upload is stored before its row is written, so one cut short leaves an object no row names, and the purge found objects by their rows alone.
Those bytes, ciphertext the backend can't open, outlived the account.

An account whose wipe was already recorded done keeps no user id, so what it may have left is not found this way; one whose wipe still waits is swept.

Clients and the edge are unchanged.
