# A link put in a folder's place leads no file call out of `~/Sylo`

- **PR:** #6369 (deep-gated)
- **Rules:** 163, 164, 165, 205, 207 and 212 amended in place
- **Browser-box spec:** no wire change, no new minor

The box looked at each folder on the way to a file of `~/Sylo`, found no link, and then went to the file by its path. A program on the computer that put a
link in a folder's place between the two had the box follow it. A put and an edit wrote outside `~/Sylo`; a file was taken from outside it, and a listing named
what was there. A stream's file and its removal had the same instant at `~/Sylo` itself.

The box now opens each folder without following a link, from `~/Sylo` down, and reaches everything in it through the descriptor it opened: on Linux
`/proc/self/fd/<n>/<name>` is the entry `<name>` of the folder `<n>` holds, whatever is at the folder's own path by then, as `openat` and `renameat` name it. It is one
piece of the broker (`computer-folder.ts`), which every file call goes through.

A folder is opened to go through it and not to read it (`O_PATH` on Linux), so one its user may enter but not read works as before for
a file named in it: with mode 0300 it takes a put, an edit and a read, with mode 0100 a read. A listing opens each folder once, from the one it is in, and holds that one only while it has more folders to go to. It stops when its
call's budget ends or the call is cancelled (rules 20 and 21), where it used to go on for no one and hold the computer's line. The folders are gone through in
the order of their names, so in a tree of more than 100000 entries what is left out is, for the most part, what the answer would name last.

What this replaces: a stream's look, by device and inode, at whether `~/Sylo` was still the folder it opened in before a file was removed. The box holds that
folder, so it removes the file from it, also when a program has moved it away, where the file used to stay. A stream that comes while `~/Sylo` is moved away and
made again is placed in the new one, where it used to fail.

A put where `~/Sylo` itself is a link fails, as a stream did and as a read found nothing; it used to be written where the link led. The next run takes such a link away
and makes the folder (rule 208).

## Security considerations

A program and the box are one user, so most of what a swapped link reached a program could reach by itself. What it could not is what a run is not shown (rule 208): the
coding programs' sign-ins and the Chrome profile, which the box itself sees. A link to one of those was a way to have the box read it to your Sylo, or write in it.

- **A folder that is moved.** The box stays in the folder it opened, wherever a program moves it, so a file can end up outside `~/Sylo` in a folder that was in it when
  the call began. That is what the program would have by moving the folder a moment later. It cannot move one of the masked folders into `~/Sylo` first: in a run
  they are mounts of their own.
- **A file in a folder.** Its last name is opened never through a link, and a move or a removal acts on the name itself. The mode of a new file is set through the
  descriptor it was written with, so a link put under its staged name has no other file's mode changed.
- **What stays.** Inside `~/Sylo` a program can still change a file, or put another under a name, between the box's last look and its move. That is its own to do there.
