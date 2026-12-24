# A song's own cover fills its track's `art`

- **PR:** #6331
- **Rules:** none new; the change `music`'s "Art" is done as it said, with no new member and no capability
- **Deep-gated:** yes (a new write beside the person's files, a paid call)

A track whose file's tags hold a cover carries `art`: the reference (rule 1002) of that file's thumbnail, which your Sylo made of the cover and a device reads with `library_thumbs_get` (rule 1005) by the file's id. The file carries the same reference
as its `thumb`, at the oldest renderer (`r` 1). It is named a moment after the song is added, and the track is told again with `music_track`; a library from before is gone over once, after its first `music_list`. A song with no cover, one your Sylo
made, and one whose picture can't be read keep no `art`, and a device draws its own picture for them.
