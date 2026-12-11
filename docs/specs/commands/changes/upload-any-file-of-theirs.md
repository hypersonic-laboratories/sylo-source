# `sylo browser upload` puts any file of theirs in a page, a file of their computer where their folder settings let their Sylo see it

- **PR:** this one
- **Rules:** 131 amended in place (the `--doc` item, step 2 and "Whose choice a file is", now "Which file"), and rule 249's `--file` of `sylo computer files` (change `kept-list-shape-and-files-in`) loses its refusal of a file the person did not name; the device-host spec's rule 99 amended in its notes on the command line (change `upload-folders-every-path` there). No new rule, code, op, flag or frame member, no client protocol minor, no capability.

There is one loop, and it had no gates: rule 131's check that the person named the file, by a word of their own in the task's brief or their messages, was never applied in it, and the code that carried it is deleted. A `--doc` is any document the work reads, as `sylo doc read` reads one; a `--file` any file of Files the work opens, as `sylo files` opens one; a `--mac-file` any path, whose part 1 carries `folders`, so the Mac reads the file only where the folder it really is in lets the work see it (the device-host spec, rule 99), and its `not_allowed` is worded as `files-share`'s (rule 218). The refusal `The person hasn't named that file, so nothing was put in the page.` is gone, as is `sylo computer files --file`'s `The person hasn't named that file, so nothing was put on the computer.`

A path the person's words named was read in any folder; it now carries `folders` as every other path does (change `upload-folders-hold-in-lab` gave it to the rest), so a folder they set to see Deny or Ask stays shut whichever words named the file: a setting they made, held as they set it. The home folder and the Sylo folder start as see Allow (the device-host spec, rules 19 and 24), so `~/Sylo/contacts.vcf` and a file in `~/Documents` go in as before.

`sylo browser upload`'s manual says what happens: `--doc` is a document's id, and `--mac-file` is read where their folder settings let your Sylo see it.

**Unchanged.** The result line, the size cap, every other refusal, and the press rule 85 judges when the page sends its form.
