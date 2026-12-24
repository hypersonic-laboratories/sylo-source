# A file written whole keeps the keys that were hidden in it

- **PR:** #6338 (deep-gated)
- **Rules:** 164 amended in place; 25 names it
- **Browser-box spec:** `hello.minor` 51 (`COMPUTER_KEPT_PUT_MINOR`), no new op

`sylo computer read` shows a key kept on the computer as `[a kept key, hidden]` (rule 192), and `sylo computer write` writes the text it is given. A file
read, changed and written back whole had the mark where its key was: the key was gone from the file, and nothing said so. An edit (rule 212) leaves the
key, but a coder also writes files whole.

The box has the file and the key, so it puts the key's own bytes back as it writes the new text, and answers how many went back. Your Sylo says that, and
which marks are only text. Nothing is refused, and what a text says is not judged: a mark that stands nowhere the file had a key is written as text.

## Security considerations

Secrets never reach the model, and here no secret may move either: a key in another file could be served, pushed or sent. The box is where both hold.

- **Only into the file that has it.** The keys that can go back are those hidden in the file `name` is at that moment. A mark written to another path, over a
  link or to a new file is text. No key is looked up by its name or taken from the folder of kept keys.
- **Only where it stood.** On a line that names the key as before, and on no more such lines than the file had it on. A write can do no more with a key than
  edits of the text around it, which rule 212 makes up to a key's very edge: the file is the same, and so is who can read it, as its mode stays too.
- **Never a guess between two places.** Lines that begin alike (`API_KEY=` of two services, the `key:` of a server and of what is public) are told apart by
  the lines above and below, whether the file has a key there or something else. When those disagree, or two places are as close, no key goes back: a missing
  key is said, and one sent to the wrong service is not undone.
- **The count tells nothing of a key.** It is of marks and lines a read shows. The beginning of a key at the file's end (change `ends-in-eights`) goes back
  only while a read still hides it, whether the letters after its eighth are right or not.

A key the box could not put back is still in the folder of kept keys, and code writes it with `sylo-secret`.
