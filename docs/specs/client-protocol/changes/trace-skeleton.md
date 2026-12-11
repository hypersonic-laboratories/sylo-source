# A trace of work that touched a sensitive fact keeps its command skeleton

- **PR:** #4252
- **Rules:** 649 (amended in place); no capability, no wire change

A turn or run that read or wrote a sensitive fact (rule 372) used to keep no trace at all, so a failed command on any conversation that held a private note left nothing to read. It now keeps a trace marked `"skeleton": true`: the turn's timings, tokens and cost, and for each command only its name in the catalogue, how it ended (`ran`, `help`, `error`, `refused`, `card`), its error code and its duration, and the name of each error a handler threw. It holds no message, no model call, no command line, no flag, no result and no notice, the same field rule as the `command.ran` log line. Work that began before a deletion the person's own frame made (a removal, an erasure, an edit that marks a fact sensitive), and a trace that quotes a sensitive fact, still keep nothing.
