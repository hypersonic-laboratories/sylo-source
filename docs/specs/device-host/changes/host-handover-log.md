# The handover keeps a log of each attempt, and shows no home path

- **PRs:** #2784, #2791
- **Rules:** 118 amended in place (item 3: no path of this computer; new item 7: the log); no new rule number, op, argument, code, wire member or vector, no client protocol minor
- **Deep-gated:** yes

A reply quoted in a digest could repeat the path of a file Sylo saved for the session (`<folder>/.sylo-attachments/<session>/<name>`), which holds the person's home user name. Every member of a digest, and the folder, is now masked for a path before it is cut: an attachment path is `[attachment]` and a home folder is `~`.

The host kept no record of its handovers, so a Remote Journal line that never came could not be explained afterwards. It now writes one line for each attempt to a small local log (two files of 32 KiB at most): time, a hash of the session's id, outcome and counts. No word of a transcript, folder or path is in it, and it is never sent.

A desktop release is needed for either to reach a Mac.
