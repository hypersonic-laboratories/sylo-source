# A file written whole keeps the header values and tokens hidden in it

- **PR:** #6372 (deep-gated)
- **Rules:** 164 amended in place
- **Browser-box spec:** no wire change, no new minor

A read of a file hides two kinds of secrets, in two places. The box hides the keys kept on the computer (rule 192). The command then hides, in the text the box gave,
sign-in tokens and the value of every cookie and authorization header (the commands spec, rule 123), and a kept key in such a value goes under the command's mark with the rest of it.
A file written back whole had its kept keys put back by the box (change `keys-kept-in-a-whole-write`), which knew its own mark alone. The command's marks were written over what they
stood for, and the answer said nothing.

The command's rules now live in one piece both use (`packages/protocol/src/box/secret-parts.ts`). When a text with any of the three marks is written over a file, the box makes of
that file the text a read of it shows, by the same rules, and so knows what each mark stands for. What goes back, and where, is decided as for a kept key. The box needs
nothing told to it: no frame changes, and `kept` in the answer counts all that went back. A box from before this change counts kept keys alone, and the command then says of the other
marks that they are plain text, which they are.

## Security considerations

Secrets never reach the model, and here none may move either. What a read shows is unchanged, to the letter.

- **What the count tells of a value: next to nothing.** Which mark stands for which value is decided on what a read shows. One last look is at the new file's own bytes, that what
  goes back is hidden there too, so in a text that puts marks beside a list's other strings the count can turn on the punctuation in a value. A value that is the mark itself counts as
  text. Neither tells its letters. Two kept keys that are the same are taken as one key; two header values never are, as
  a header's value may be a short one, and the answer would say whether a value written beside it is the same.
- **A header's value ends where it ended.** What follows a value on its line can decide how much of it is hidden (`nul` with an `l` after it is JSON's `null`, which holds nothing to
  hide). It goes back only before the character that was there, so what is written after a value is no way to ask what it is. After a token anything may follow.
- **Hidden in the new file too.** What would show there does not go back: a cookie in a list whose `set-cookie` name the new text leaves out.
- **Rules that differ.** A box and a command of different builds may find different places. A mark then has no place in the file and is text, or stands on its line as it did and takes
  what that line has. Neither shows anything or puts a value on another's line. A command from before this change that has the count (browser-box minor 51) takes all that went back
  for kept keys: it calls a header's value a hidden key, and may leave out that a kept key's mark is only text. That lasts while the two builds differ.
