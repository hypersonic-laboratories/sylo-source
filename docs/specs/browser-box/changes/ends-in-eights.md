# A kept key at an open end is not told letter by letter

- **PR:** #6338 (deep-gated)
- **Rules:** 192 and 195 amended in place
- **Browser-box spec:** no new minor: what is hidden changes, and no frame

The end of a file taken, of a run's output and of a job's is an open one (rule 192): a program may still be writing a key there, so a beginning of one is
hidden. It was hidden from eight bytes on for as long as each byte was the key's, and shown from the first that was not. Text written at an end and read
back was therefore hidden when its last letter was right and shown when it was wrong, and a key whose first eight characters are public, as many services'
are, could be read off one letter at a time. Two cuts the box makes itself did the same: the end of what it holds of a run that printed more, and the
start of a job's latest output, where a right letter showed the text before the cut and a wrong one did not.

- **An open end is compared eight characters at a time.** The first eight, then each eight more; what follows the last whole eight is hidden without being
  compared. Every form is held to the same characters of the key: sixteen hex digits, where eight told of four characters.
- **Only a key's own whole is compared past that.** Text after a whole key at an end shows, though a longer form of the same key begins alike, so the end is set
  against the key found whole there. It was set against any kept value found there: a second value with a letter to try in it answered that letter.
- **A cut the box makes is no open end.** The box has the bytes on both sides of it, so a key across it is found by all of its bytes.

What a program is writing of a key still does not show: from its eighth character it is hidden, as it was. In a form that writes a character in more than one
byte, up to seven characters of a beginning show where fewer did; seven are what a key's plain beginning showed before.

## Security considerations

Secrets never reach the model; the box is where that holds for what a program wrote, as it alone has the bytes.

- **What an end still tells.** Whether eight characters are right, all at once, for each read. A whole key of the shortest length is told by as much, in a
  file or an output anywhere, for as long as a key is hidden at all. Where part of an eight is public, the rest of that eight is what has to be guessed.
- **What base64 tells less of.** Its characters do not end where a key's do: the last of a key, or of an eight, shares two or four bits with the byte that
  follows, and those are not compared. So an eight written so is told without those bits, and a whole key without those of its last byte.
- **How long a key is** in a form, for a key that is hidden at an end: the end is one only while it is shorter than the form. The list of kept keys says as
  much of the plain one; of a percent-encoded one it tells how many characters are escaped, and not which.
- **Asking whether a program is writing** would not do in its place. A program stopped, killed or crashed leaves half a key in a file nobody holds open, and
  a program that holds one open can write a guess in it.
- **Hiding every end, whatever it holds,** would tell nothing, at the price of the last lines of every output on a computer that keeps a key.
- **What is hidden that is no key's.** Text that ends within fifteen characters or so of a key's public beginning shows the mark for them. Text that goes on
  shows whole.
