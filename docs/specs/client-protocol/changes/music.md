# Music: the person's songs and playlists

- **PR:** #5041
- **Rules:** 1117 to 1126 new; 931 amended in place (with `sparks_music`); capability `music` (`CAPS`), no new minor; lab only (staging and local), a production server refuses every one
- **Deep-gated:** yes (new records under `files`, a paid path)

A connection that says `music` may send the library's frames and is told its changes. The frames are lowered away for any other connection (`CAP_LOWERINGS`) and refused from it (`CAP_CLIENT_CHECKS`).

**Records.** A song's bytes are a file of the person's Drive. Each song is a sealed `track` record under `files` whose id is the file's, and each playlist a sealed `playlist` record under `files`; the backend sees only kind, id, version, size and time.

**From the device.** `music_list`, `music_add`, `music_edit`, `music_remove`, `playlist_put`, `playlist_delete`, `music_make`, `music_make_cancel`, `music_keep_take`, `music_played`.

**From your Sylo.** `music_page`, `music_track`, `music_gone`, `playlist`, `playlist_gone`, `music_job`, and `music_result {ref, outcome, code?}`, which answers every frame that has no frame of its own to answer with (an add, an edit, a remove, a playlist change, a keep, a refused make, a list refused for a missing key); `ref` is the frame's `opId`, `requestId` or `ask`. `code` is one of `limit_reached`, `not_found`, `invalid`, `no_keys`, `unavailable`, and the reserved `busy` and `changed`.

**Art.** A track's `art` is a thumbnail reference of the person's Files. v1 makes none: the desk reads a song's embedded cover but turns it into no thumbnail, so `art` stays empty and a device draws its own picture for every song. A later change fills it without a new member.

**Limits.** 5,000 songs, 500 playlists of at most 5,000 songs, 200 songs in one `music_add`, 16 songs made a day (UTC), 2 requests of the app making at once, 50 ids in one `music_played` (a device sends one about every 5 minutes).
