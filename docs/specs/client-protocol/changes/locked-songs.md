# A song goes into Locked with its file

- **PR:** #6339 (deep-gated)
- **Rules:** none new; the change `music`'s library follows a file into Locked and out, and the locked item's record (change `drive_locked`) stays as it is
- **Capability:** none new: no frame changes

A song is a file of the Drive and a `track` record beside it (its title, artist, album, plays and, for a made song, its words), under `files`. A file that moved into Locked left that record where it was, so Music went on listing
the song by name and your Sylo could read it.

What Music keeps of a song now goes into Locked with the file: `{v: 1, track, version, size, media, places}`, which is the `track` record, the version it had, and each place in a playlist as how many songs came before it (`at`)
and the ids of up to 40 songs on each side, nearest first. It is padded and sealed under the item key, in the context `{scope: files, kind: track, id: <the file's>, version: 1}`, and kept in the file's own row of the object's
storage, beside the item's record. The step that swaps the file's record writes it, deletes the `track` record and takes the song out of every playlist; the devices hear `music_gone` and each `playlist` as for any song that goes.
A song that changed after it was read to be sealed refuses the move with `busy`, as a file that did does.

A move out opens it with the released key, like the rest of the item: the track is written again, `music_track` tells it, and the song is back in each playlist that still exists, behind the nearest song that was before it, else
ahead of the nearest that was after it, else as far in as it was. Bytes that do not open (left by an earlier stay in Locked, whose item key is gone) are nothing, and the file comes out all the same. Deleting the item, or Locked,
deletes the row and this with it.

It is in the row and not in the item's record because that record is a strict schema: one with another member is not read at all by a server that does not know it, which would hide the item and leave it out of a delete of Locked.
Such a server shows the item, moves it out and deletes it as before; a file it moves out comes back as a file, and its song is to be added again. The row is the object's alone, so the backend holds no copy of it, and an account
moved to a computer carries it.

A file whose track did not open when it went into Locked (a damaged row, an older key) keeps that track where it was, no longer shown, and so does a song locked before this. It is shown again when the file is out and the track opens.

## Security considerations

- **What your Sylo and the backend can still tell.** Your Sylo's storage says that a locked item has something beside it, and its size padded to a step. The backend sees the delete of a record of the kind `track` with the file's
  id, as it saw its puts.
- **Tracks that stay.** Those two kinds of track stay under `files`, no longer shown, until the file comes out or is deleted: an item's key is on the person's devices alone, so nothing can be sealed into an item later.
