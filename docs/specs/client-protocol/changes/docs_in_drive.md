# A flipped account keeps as many documents as its Drive holds

- **PR:** #3250
- **Rules:** 430 amended in place (the limits on documents and pictures); capability `docs_in_drive` (`CAPS`), no new minor and no new rule number
- **Deep-gated:** yes

Once the person's documents, pictures and their thumbnails are held by the backend with the rest of their Drive (the Drive's move into blobs, on a local or staging Sylo only), the two limits of rule 430, 600 documents and pictures and 268435456 bytes of body, are no longer applied to that person. The Drive's own room is the only limit: a save that would not fit it is refused `full` ("The person's Drive is full.", and "Your Drive is full." in a client), as every other save to the Drive is. The limits come back the moment the account is moved back to holding them in the object, and an account that was never moved keeps them as before. The body's size limit (1048576 bytes) and the 5 new documents a turn or a run writes hold as before.

The `usage` frame (rule 780) may carry `docsInDrive`, the value `true` and nothing else, to a connection that speaks `docs_in_drive` alone, and only while the person's documents are held in the Drive. A client with the capability that reads it does not count the Library's items against 600 or 256 MiB: it never shows the notice for the saved items ("You are near the limit on saved items." and the one at the limit), and the Drive's bar speaks for the room. A connection that does not say `docs_in_drive` is sent the frame without it, and reads the limits and the notice as it always did.

Nothing here is a name, a type or a word of a document or of the person, and no log line holds more than that the state is flipped.
