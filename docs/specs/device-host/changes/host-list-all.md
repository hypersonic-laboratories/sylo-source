# The model's session list is the sidebar's: the host's own runs are in it, said to be runs

- **PR:** #4382
- **Rules:** 63 amended in place (`code_sessions` leaves nothing out for being a run of this host, and says which are); no new rule number, op, argument or code; no client protocol minor and no capability

`code_sessions` left out every session, and every process, that a run of this host wrote (`Exclude::of`), while the sidebar's list has no such exclusion. A run an earlier instance of the host started and that still goes is the same run on disk, so a session the sidebar showed live ("App Store Submission") was no session to Sylo.

- **Listed.** A session a run of this host writes, going or ended, is listed as any other, with the same name and state, and under the same folder rules (rule 62): only folders the person allows.
- **Said.** Its line says `, host run <id>` after `release` and before `, in <folder>` (`, host run` alone when no run's record names the session), `<id>` being the run's id, the one `code_events` and `code_send` take. It carries no `, elsewhere`, `, deliver`, `, release` or `, typed words only`: the host's own run is not another program.
- **Still not reached by its id.** `code_session_read`, `code_session_send` and the rest of the model's tool plane still leave a host's own run out (`Exclude::of`), so a session id of such a line answers `not_found` there; the model reaches the run through its id. The person's own words and reads are as before (change `host-runs-by-session`).
- **Order and size.** Unchanged: live first, then by when each was last active, at most `limit` (1 to 50). A Sylo older than this change does not read the extra word and leaves the line out, as it leaves out any line it does not know.
