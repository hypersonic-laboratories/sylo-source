# A file of the person's up to 10 MB goes onto the computer

- **PR:** #pending
- **Rules:** 256 (new); 249 and 124 amended in place
- **Browser-box spec:** change `bigger-files-in`, rules 204 to 207, `hello.minor` 43

`sylo computer files --file` (rule 249, change `kept-list-shape-and-files-in`, the lab capability `files-in`) put a file of up to 1048576
bytes in `~/Sylo`, the most one put of the box carried. From this change it puts in a file of up to 10485760 bytes, the most a file of the
person's Files holds (the client protocol, rule 769), so most PDFs, spreadsheets, decks and photos the person attaches or keeps go in. Nothing
else of the command changes, and a mode without `files-in` is as it was. `--doc` is unchanged: a document is at most 1 MiB, and goes as it did.

**Rule 256. A file past 1 MiB.** A file of more than 1048576 bytes goes to the box as a stream (the browser-box spec, rule 204): its first
part names the SHA-256 of the whole file and each later one the stream the box answered with, and it is placed only once the box has checked
it whole. A file of at most 1048576 bytes goes as rule 164's put, whatever the box. The refusals of rule 249 keep their order; what changes:

- A file of more than 10485760 bytes, by its entry or by the bytes opened: `limit_reached`, `That file is larger than the 10 MB that goes
  onto the computer, so nothing was put in.`, hint `Say so plainly. Its words, when it has any, read with sylo files read.` (the size was
  1 MiB, and is written as `sylo computer files` writes sizes from 1048576 bytes, in MB).
- A file of more than 1048576 bytes to a box below minor 43, which takes no stream: `limit_reached`, `That file is larger than the 1 MiB
  this computer takes, so nothing was put in.`, with the same hint. It is said after the box was started and said its minor, and before
  anything is marked or sent.
- The box's disk without room for the file (the browser-box spec, rule 206): `limit_reached`, `The computer's disk has no room for that file,
  so nothing was put in.`, hint `Delete what isn't needed in ~/Sylo with a run, then put it in again.`
- Any other refusal of the box (a disk whose room it can't read among them), and any part answered otherwise than as the part sent (part 1
  with its parts and a stream, a middle part with its own number and the parts, the last with the size): rule 126's `unavailable`, as before.
  Your Sylo sends no part after the first answer that is not the one asked for.

The result is rule 249's, its size as `sylo computer files` writes one: `Put file #<id> in ~/Sylo as "<name>", 4.2 MB, as it is. ...`. The
manual of `sylo computer files` with `files-in` says `up to 10 MB` where it said `up to 1 MiB`.

The marks are rule 249's: the box's mark and the root's `outside` (and `steered` for limited work) are set before the first part goes, and a
file refused for its size or the box's minor sets none.

The name a file is written under (rule 249's, its leading dots dropped) is never one the box stages files under (`.sylo-put-`), which the
box refuses.

**Vectors.** The definition `describe-computer-files-in` says `up to 10 MB`.
