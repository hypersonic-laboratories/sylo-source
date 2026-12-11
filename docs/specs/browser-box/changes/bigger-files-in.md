# A file of up to 10 MiB goes onto the computer as a stream

- **PR:** #pending
- **Rules:** 204 to 207 new; 164 amended in place
- **Browser-box spec:** `hello.minor` 43 (`STREAM_PUT_MINOR`)

A file put onto the computer (rule 164) was held to 1048576 bytes. The wire was never the bound: every put already went in parts of 15000
bytes, well inside a call's 24000 code points. The bound was the box's memory: it kept every part of a put in memory and wrote the file only
with the last, and the op's own table held `size` to 1048576 and `part` to 70. A person's PDFs, spreadsheets, decks and photos are mostly 1 to
10 MB, so the commands spec's `sylo computer files --file` (its rule 249) could not put most of them in. From minor 43:

**A stream (rule 204).** `computer_put` takes `sha256` on its part 1, the SHA-256 of the whole file, which opens a stream of up to 10485760
bytes (the most a file of the person's Files holds, the client protocol's rule 769), in up to 700 parts of the same 15000 bytes. The box
answers part 1 with the stream's id, 32 hexadecimal digits it draws at random, and every later part names it as `stream`, in order, with the
same name and size. A put that names neither is rule 164's, unchanged, and still at most 1048576 bytes; a box below minor 43 refuses both
members, and your Sylo never sends a file over 1048576 bytes to one (the commands spec, rule 256).

**Written as it comes, placed when whole (rule 205).** Each part is written to a staged file of the box's own in `~/Sylo` as it comes, every
byte of it (a short write goes on where it stopped; a write that writes nothing or fails fails the stream), so the box holds one part in
memory. With the last, the file is written through to the disk and read back whole through the descriptor that wrote it: its size must be
the one declared (`failed`, `detail` `size`) and its SHA-256 the one part 1 named (`failed`, `detail` `digest`). The box checks what is on
the disk, not what it meant to write, because a write can be cut short by the system (a full disk, a file size limit) and still have been
counted; reading 10 MiB back costs a few milliseconds. Only then is it moved over its name in one rename on the same disk, as rule 164
moves its file, and the box looks that the staged name is its file just before and that the name is it just after.

**Bounds (rule 206).** The box's own ceiling of 10485760 bytes, whatever let the call through; at most 2 streams open, their sizes at most
16777216 bytes together (`busy` past that); a disk with less room than the size and 64 MiB more refuses the stream before a byte is written
(`too_large`, `detail` `disk`), and so does a disk whose room can't be read (`failed`, `detail` `disk`); and a stream that takes no part for 60 seconds is dropped.

**Nothing left behind (rule 207).** A failed, refused or dropped stream has its file removed, a box that stops drops every stream, and a
broker that starts again removes the regular files and links the last one left at its first call of the computer's line. No file put in may
be named with the staged prefix `.sylo-put-` (rule 164 amended), so the sweep never removes a file someone put in.

The parts are calls of the computer's line, one at a time, each with rule 164's 15 s budget: a 10 MiB file is 700 of them.

## Security considerations

What can go wrong, and what stops it:

- **A file too large for the box.** The box checks a stream's size against its own ceiling of 10 MiB, not only the edge's, and against the room
  on its disk, before it writes anything; a room it can't read is none. A part that would take a stream past its size drops it. It holds one
  part of 15000 bytes in memory per stream, never the file.
- **Too many streams at once, or one left open.** At most 2 streams are open, 16 MiB between them, and part 1 of a third is refused without
  dropping either. A stream with no part for 60 seconds is dropped and its file removed, so a transfer that stalls or is abandoned (your Sylo
  restarted mid-file, a connection lost) holds nothing for long.
- **Parts from somewhere else, or out of order.** Only the connection to your Sylo, which holds the box's secret, sends calls at all (rule 6).
  A part names its stream by an id of 128 random bits the box drew and gave only in its answer to part 1; the staged file is named by other
  random digits, so a program in the box that lists `~/Sylo` learns nothing that names a stream. Each part must be the next one, with the same
  name, parts and size; anything else is `out_of_order` and changes nothing. Your Sylo reads every answer and stops at the first that is not
  the part it sent.
- **A file cut short or changed on the way, or on the disk.** Every byte of a part is written or the stream fails, and at the commit point the
  file is read back from the disk and checked by its size and its SHA-256, which part 1 named; a mismatch removes it and writes nothing. A write
  the system cut short (a full disk, a file size limit) is never placed as if whole.
- **A half-written file read as whole.** The file appears under its name only by one rename after the check, so no program reads it there
  unfinished. Until then it is readable by the box's user alone.
- **Leaving `~/Sylo`, or a name the box sweeps.** The name is one part of a path (not `.`, `..`, nor with a `/`) and never starts with
  `.sylo-put-`, checked by the box itself and by the call's check on every put; the staged file is made never over anything and never through
  a link; a link of the name is replaced itself, never what it points to, as rule 164's put does.
- **Files left behind.** Every way a stream ends unfinished removes its file, and a broker that starts again removes any a broker before it
  left, by the exact staged names and only a regular file or a link (a folder, a pipe or any other file stays).

What it does not stop: a program running in the box as the same user while a stream comes can read or change the staged file, as it can any
file in `~/Sylo` once placed. The box looks that the staged name is its file just before the move and that the name is it just after, and
fails the stream otherwise, removing what was moved over the name; a program can still act in the instants between those looks and the move,
and can change the file's bytes after they were checked. Node has no rename or link by descriptor, so the move goes by path: the looks narrow
the window, they do not close it. Removals go by path too, so the box removes a file only while `~/Sylo` is still the folder the stream opened
in (same device and inode, a folder and not a link): a program that swaps `~/Sylo` for a link to another folder gets nothing of that folder
removed, unless it swaps it in the instant between that look and the removal. A program that moves `~/Sylo` itself away while a stream comes makes the stream fail, and the stream's file
stays in the folder it moved (removed by path, as the box has no descriptor of the folder to remove it through): the user's own leftover, in a
folder that user moved. The SHA-256 proves the file arrived as your Sylo sent it, not where its bytes came from: what it holds is still outside
content (the commands spec, rule 122).
