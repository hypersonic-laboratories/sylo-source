# Music: the person's own songs, and songs your Sylo makes

Sylo Music is a class C app (like Code) that plays the person's songs and shows the songs your Sylo makes for them. It exists on every deployment whose place offers a music service, and a store build carries none of it. The contracts are the client protocol's rules 1117 to 1126 and the capabilities `music` and `sparks_music`, the
commands spec's rules 263 to 267 and the apps spec's rules 30 to 32.

## Shape

```
Music app (apps/app/src/apps/music)  ── client protocol capability `music` ──▶  MusicDesk (apps/edge/src/music/desk.ts)
  library screens, player, queue                                                   ├─ sealed `track` and `playlist` records (scope files)
  expo-audio (patched): background + lock screen                                   ├─ the Files desk: a song's bytes, as the person's Drive files
  file_get for bytes (existing)                                                    └─ host.musicMaker(meter, work.books("music"))
`sylo music …` (packages/cli/src/namespaces/music.ts) ── SyloContext.music ──────▶      = Services.music.maker(...) ─▶ the provider's compose call
```

One desk owns the library and the making; the app and the commands are two doors onto it. Bytes stay in Files; Music adds only metadata records beside them.

## The library

A song is a file of the person's Drive (`audio/*`): uploaded ones in `Music`, made ones in `Music/Made by your Sylo`, kept by the Files desk and counted in the person's Drive storage. Each song has a `track` record
under `files` whose id is its file's (title, artist, album, year, genre, length, source, favourite, plays and, for a made song, the request that made it); each playlist is a `playlist` record. They are sealed with
the keys of that scope, so the object's rows and the backend see only kind, id, version, size and time. Their copies wait in the outbox for an intent naming `files`, and
hold up nothing of the conversation's (backend API spec, rule 40). Artists and albums are not records: a device groups tracks by `albumArtist` or else `artist` and `album`.
A library holds 5000 songs and 500 playlists. Tags are read on the server once, when a track is added, by `packages/domain/src/music/tags.ts` (ID3, MP4, FLAC; bounded, total, cleaned; it never throws).

**Consistency with Files.** `FilesDesk` has one hook, `fileGone(id, why)` (`trashed`, `restored`, `deleted`, `locked`, `unlocked`), called on every path that sends `file_gone`. A trashed or deleted file's track leaves the library and
every playlist, and a restore brings it back from the kept record. "Remove from Music" deletes the track and leaves the file.

**A song in Locked.** When a song's file moves into Locked, the lock desk asks Music for what it keeps of the song (`songOf`: the track, its record's version, and its places in the playlists, each with the
songs beside it) and seals that under the item's own key into the file's row (`files.beside`, client protocol change `locked-songs`). In the step that swaps the file's record the track's row goes, the playlists lose
the song, the outbox is given the delete of the track's record and every device is told (`music_gone`, `playlist`), so no list, playlist, search or command shows it and nothing of it is under a key your Sylo holds. A song or a file
that changed while it was sealed refuses the move (`busy`), and an add that read a file which has gone into Locked since adds nothing (`not_found`). When the file comes out the bytes come with it: the track is back as it was, and in
each playlist that still exists beside the songs it stood beside. Deleting the locked file, or Locked, deletes the row. A track that did not open when its file was locked, or whose file was locked before this, is only taken out of
what is shown (looked for once each time the desk loads): it can't be sealed into an item only a device opens, so it stays a record under `files`, unseen, until the file comes out or is deleted.

**Art.** A track's `art` is the reference of its file's thumbnail, made of the cover the song's tags hold (JPEG or PNG, at most 1 MiB, inside the first or last MiB of the file). After an add is answered the desk goes over the songs still due
(`music-covers` in object storage: ids only, so a restart goes on), one at a time: it asks Files whether a cover could be kept now (`FilesDesk.coverRoom`), opens the file, has the image engine (`Services.images`) make the picture a still WebP of at most 512 pixels and 48 KiB with no
metadata (`makeCoverImage`), keeps that as the file's thumbnail (`FilesDesk.keepCover`, sealed under `files`), names it on the track and tells the devices. The tag's own bytes are never kept or sent. Each transform asks the account's
day and is booked under `music`. A song with no cover, or one the engine can't read, is looked in once. While the Drive or the day has no room, or no key is held, the pass stops and goes on at the next read of the library; a song that cannot be
done for a reason of its own (its file waits for a key, keeping it failed) goes behind the others and is tried again after them. A made cover that is not kept yet waits sealed in object storage (`music-cover:<id>`, under `files`), so a song is
paid for once; it goes when the cover is kept, and at once when the song leaves the library or is trashed or its file moves into Locked (`fileGone`), so a locked file's picture is not left under a key your Sylo holds. One made of contents the file no longer
holds goes too, and the song is looked in again, as is a song whose file comes out of Locked. A library from before covers were read has no such row, and its first read puts every song in it. A song your Sylo made has no cover.

## Making a song

Both doors call `MusicDesk.make(work, input, signal)` and nothing else reaches the maker: a turn's `sylo music make` passes the command's work, the app's `music_make` frame (which has no turn) a work of its own,
`screen:music`, one for the account, with the person's own books, at most 2 requests making at once (never lifted) and `ask` as the frame's idempotency key. The order inside `make`, each step a test:

1. `musicBody(input)`: the flag rules and the lyrics plan; a refusal here has taken nothing.
2. `host.musicMaker(meter, work.books("music"))`, per request, never cached; undefined is `unavailable`.
3. The work's place and the in-flight hold, before any await.
4. The day's `take(takes)` (`DayCap`, 16 a UTC day, kept in storage under `music-day`).
5. The week's Sparks and the account's day, with the takes in flight held at their price.
6. Room in Files for each take.
7. Send. A refusal at 4 to 6 gives back what 3 and 4 took (`DayCap.giveBack`); after 7 a take counts toward the 16 whatever came back.

`Services.music` is a factory (`MusicMakers.maker(meter, guard)`), not a prebuilt maker, so the guard of the work in hand is required in the type and `tools/src/paid-calls.test.ts` checks the one caller. A home
fills it with `notHere("home")`. The provider sits behind one `MusicMaker` (`apps/edge/src/model/music-make.ts`), whose body builder `musicBody` is the only way a request is made.

**The lyrics plan.** `lyricsPlan` and `checkPlan` (`packages/protocol/src/client/music-plan.ts`, shared by the desk and the app, so the screen and the desk cannot disagree) turn the person's lyrics into the provider's
chunks: at most 30 serialized lines of 200 characters and 3 to 120 seconds a chunk. `checkPlan` runs on the serialized chunks before `fetch`. What the code does, step by step:

- Stanzas split at blank lines; a leading `[name]` line names one. A line over 200 characters is refused; lines are never changed.
- **Line cap.** A stanza holds 30 serialized lines, 29 lyric lines when it carries its name. Over the cap it is cut into consecutive parts. An unnamed stanza is cut into `ceil(n / 30)` parts of as even a size as possible, the first parts
  taking the extra line. A **named** stanza keeps the name and **29 lines** in its first part, and the lines that remain are shared evenly among `ceil(rest / 30)` further parts without the name. So a named stanza of 40
  lines is 29 + 11, not 20 + 20; an unnamed one of 31 lines is 16 + 15 and a named one of 30 is 29 + 1.
- **Share the length** by lines, to the millisecond by largest remainder; a part over 120,000 ms is cut again into `ceil(D / 120,000)` pieces whose time is shared evenly and whose lines are as even as possible; a part
  of one line that would be sung for over 2 minutes is refused. A part under 3,000 ms is raised to it, the time taken from the longest parts; too many parts for the length (`n x 3,000 > length`) is refused.
- **Styles.** `positive_styles` from `--style` split at commas (at most 10 of 50 characters), the first chunk padded to at least 6 from a fixed list; later chunks carry the first chunk's; `negative_styles` is empty.

**Async job.** The provider answers only when the whole song is made, a minute or two. The desk runs each request as a promise with a content-free row in object storage (`music-job:<id>`: state, start, price, length,
takes and the provider's pending ids, no words), so a restart finds it and books its takes `lost`. Every connection that speaks `music` is told with `music_job`; the device that asked plays take 1 as soon as it is `ready`.
Each take is its own request, file and track (`made.take` 1 or 2); "Keep this one" trashes the other's file. The finished MP3 is saved to `Music/Made by your Sylo` before anything else happens to it.

**Plays by itself.** The app starts a made song with no tap in one place, `apps/app/src/apps/music/autoplay.ts`, under five rules: (1) only for an `ask` this app instance sent from Music's Make and has not cancelled, so a make from chat, a routine
or another device never plays; (2) only if the app stayed in front from Make to the ready (`hidden` or `away` ends it for good, and nothing starts when the person comes back); (3) once per ask, the first frame that shows take 1 `ready` with its track held
(or, once the job has left `making`, the first ready take), so a job told again does nothing; (4) never over their audio: with a song playing or loading, or a voice message going, take 1 is put next (or, with nothing playing, left for a tap), otherwise
`playNow`; (5) a changed connection or a sign-out forgets every ask. What is not started stays in the row as "Your song is ready" with Play.

**Retention.** The provider keeps each generation in its account history, and a deleted item can stay in its backups for up to 30 days. After a take is saved, `maker.forget(id)` asks the provider to delete it, and the
pending id stays in the job row until the delete answers 200 or 404: it is retried at every wake (at most 10 a wake) and never dropped, and from the third failed try each failure logs a content-free `music.unforgotten`. The
sentence the product says is true in every case (the commands spec, rule 264). `MUSIC_RETENTION` is `"retained"` and the log's `retained: true` stays; a deployment with Zero Retention Mode sets `MUSIC_ZERO_RETENTION=on`.

**The server's frame for refusals.** A frame with no frame of its own to answer with (an add, an edit, a remove, a playlist change, a keep, a refused make) is answered `music_result {ref, outcome, code?}`, where `ref`
is the frame's `opId`, `requestId` or `ask` (client protocol, rule 1124).

**Which places.** The edge (`apps/edge/src/sylo.ts`) drops `music` from the capabilities when the place's music service is not offered (`notHere`), so an account on a host with no key and no fake
is not offered the namespace, and the app's frames are answered `unavailable`.

## After the app was away

The app misses the frames sent while its connection was down or its app was in the background. So the library is read again when the connection is back and when the app comes to the front, and a read that fails is tried again by itself a few times before the person's Try again is the only way. The desk tells every song still being made ahead of the first page of a read: a job the app holds as making that the desk did not tell has ended unseen, and its row goes (the songs are in the library).

## What never happens

A request leaves only through the one maker, built per request with the work's own guard; the key is read in `music-make.ts` alone and is in no log, error or frame; nothing in a request names the person; nothing of a song,
a prompt or a title is stored or logged in plaintext (the job row has numbers, states and opaque ids); the fake is never used outside tests and local builds; a track names only a file of this person's Files;
and a store build carries no background-audio declaration and no Music code. The spec's section 3 lists each with its boundary.

## On the device

Phones play through one `AudioPlayer` owned outside any screen, with a patch to expo-audio that adds next and previous to the lock screen behind a new option (voice playback is unchanged). Android 13 and later draw the card's buttons from the session's standard previous and next actions, which media3 drops when a button preference holds their slot, so the patch sets no buttons and the session's four track commands advertise the actions. A song's own cover is read as the Library's thumbnails are (`apps/app/src/apps/music/covers.ts`), for the rows on screen and for the songs the player holds ahead; it is drawn in the rows, the album's tile, Now Playing and the global player, and given to the lock screen (on a phone as one file in the cache beside the held songs, deleted with the next song), also when it arrives after its song started. A song with no picture of its own gets a generated 320 px cover (its title's hue, the screens' tile with a note), drawn by the player when that song starts and written once per hue to the cache. The app holds a window of
songs ahead of the playing one (60 minutes or 12 songs, 150 MiB on a phone and 64 MiB on the web), because it lets its connection go in the background; a locked phone plays what it holds, about an hour, and then stops
saying "Open Sylo to keep listening". A song that leaves the library (moved into Locked, trashed, deleted, removed) leaves the
player too (`apps/app/src/apps/music/left.ts`, `MusicEngine.leave`): it goes from the queue and its held copy is deleted; if it plays it stops at once and the next song in the queue follows, and with none nothing stays
loaded or on the lock screen. A device that was away finds out when it has read the library again. Background audio is switched on only in testing builds. Plays are batched into one `music_played` frame about every 5 minutes. The web build uses the browser's media session.
