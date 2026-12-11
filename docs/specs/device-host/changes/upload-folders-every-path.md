# The command line's `--mac-file` sends `folders` with every path

- **PR:** this one
- **Rules:** 99 amended in its notes on the command line only; the host's behaviour, ops, arguments and answers unchanged.

Rule 99 said the command line decided before the call whether the person had named a file, and that `--mac-file` read a named file in any folder. `sylo browser upload --mac-file` now sends `folders` with part 1 of every path (the commands spec, change `upload-any-file-of-theirs`), so the host reads the file only where the person's folder settings let the work see it. Without `folders` a file is read in any folder, as before.
