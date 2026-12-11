# A bare file name, found in the folders of a coding session

- **PR:** #4529
- **Rules:** 125 added; the argument, class and result tables gain `code_file_find`; one new op, appended last in the table; no new code; no host minor; deep-gated: yes

A Remote thread names a file the program wrote with a bare name (`plan.md`), as a Bash command or a helper left it somewhere below the session's folder, and `code_file_read` needs a whole path, so the link opened nothing. `code_file_find` (rule 125) takes exactly one of `run` and `session` and a `name` (1 to 255 bytes, no `/` or `\`, no control character, no first `.`), and gives the files of that name inside the folders the run or session works in, newest first, at most 8, each as its absolute real path and the time it last changed.

**One boundary.** The walk only finds names; it is not the judgement. It goes breadth first at most 6 deep, never follows or enters a link, skips hidden folders and `node_modules`, `.git`, `target` and `dist`, and ends after 3 seconds or 20000 entries (`cut`). Every match is then judged by the function that judges a `code_file_read` path (real path in the folders, secret stores, key material, places macOS guards, the open file's identity); a match that fails is dropped without a word, so the call never says that a refused file exists. At most 32 matches are judged.

**Same target as a read.** The folders are the host's record of the run or session (added folders included), origin `turn` only, class see, floor none, works locked, no Ask, not paced; nothing is written, and the activity log holds the op and the name only.

**Needs a desktop release to reach a Mac.** A host that does not list the op leaves a device with the old behaviour for a bare name: words only.
