# A bucket the person gave their computer is a place

- **PR:** #2978
- **Rules:** none; capability `drive_places` (`CAPS`), no new minor and no new rule number; deep-gated

A person who keeps their Sylo on their own computer can give that computer an S3-compatible bucket of their own (the home spec, rule 76); their Sylo keeps new files there, up to the size the person set, and moves them out again when the person removes the bucket. The storage answer already lists the places the room comes from (`places`, minor 231); a place may now be one of these.

On a connection that said `drive_places`, a place in `places` may have `kind` `s3`, a bucket with the person's own word for it in `name`, and a bucket the person is removing has `state` `leaving` while its files are moved out (`ready` and `away` as before). A connection that did not say `drive_places` is sent the usage answer without `places`, as it always was sent it. A computer's Sylo lists no place until the person has added a bucket, and the cloud lists none.

No key, address, bucket name or region ever travels in a place: the computer keeps them, and the Sylo that runs on it knows a bucket by its id, its name, its size and whether it is leaving.
