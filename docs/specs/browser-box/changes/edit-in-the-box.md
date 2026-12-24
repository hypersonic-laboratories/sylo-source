# The box makes an edit of a file itself: `computer_put` with `before` and `after`

- **PR:** #6336 (deep-gated)
- **Rules:** 212 new; 25, 28 and 166 amended in place to name it
- **Browser-box spec:** `hello.minor` 50 (`COMPUTER_EDIT_MINOR`), no new op

`sylo computer edit` took a file to your Sylo (`computer_file`, `computer_take`), changed its text there and put the whole file back (`computer_put`).
Two things were lost on the way, neither of them told:

- **A key in the file.** A file taken is cleaned of the keys kept on the computer (rule 192), so the text put back held `[a kept key, hidden]` where
  the key had been: an edit of any line of a `.env` wrote the mark over its key.
- **What a program wrote meanwhile.** Your Sylo's calls come one at a time, but the programs it started on the computer wait for none of them, so what one
  wrote between the take and the put was replaced by the older text.

From minor 50 your Sylo sends the edit, and the box makes it on the file's own bytes. No byte of the file crosses to your Sylo; the answer is a count.
It is a form of `computer_put` and not an op: the box has 64, the most a `hello` lists, and an edge from before a higher limit
would refuse the box's `hello` whole. A file that is no UTF-8 is edited as any other, and the file keeps its mode, which a put did not keep.

The text to replace is looked for only in what a read of the file shows. A match that touches a hidden key, in any form rule 192 finds, is answered as any
text that is not there. A text that quotes the mark is looked for like any other, since a file may hold the mark itself (one an earlier edit damaged does);
when it is not there the command says what the mark stands for. The text that takes the place is written as it is given.

## Security considerations

Secrets never reach the model; for an edit the box is where that holds, as it alone has the file's own bytes.

- **An edit that splits a key.** One space put after a key's public beginning would leave a text rule 192 no longer finds, and the next read would show
  the rest. No match that touches a hidden place counts, so an edit never changes a byte of one.
- **A count that answers guesses.** A match inside a key, or across its edge, would tell a right letter from a wrong one. Each stretch between two hidden
  places is searched as if it were all there is, so the count depends only on what a read shows.
- **An edit beside a key that unhides it.** The forms are found by their own bytes and not by what is around them, but for one: a UTF-16 form at an odd byte
  can be taken for its neighbour's (rule 192). So the edited bytes are looked at too before they are written.

The edit's staged file holds the file's bytes, key included, in `~/Sylo` for the length of the call, readable by the computer's user alone until it takes the
file's mode; every end removes it, and one a stopped broker left is swept (rule 207). The look and the move are two steps, as the system has no move that
depends on what a file holds: a program can still write in the instant between them, or through a descriptor it had open before. The folders on the way are
looked at before the move and not by it: a program that swaps one for a link in that instant has the new file moved through the link, as a put's is. A program
your Sylo runs on the computer can read any file there; rule 192 says the cleaning is no wall against that.
