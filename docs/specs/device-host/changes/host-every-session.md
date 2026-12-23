# The person's own sessions are listed, opened and typed to wherever they work

- **PR:** #6289
- **Rules:** 62 and 120 amended in place; no new rule number, op, argument, code or vector; no client protocol minor.

**Why.** A session was dropped from Sylo Code's list when its working folder was hidden (Sylo RS starts sessions in `~/.sylo3-development/claude-bridge/Auto`) or had been removed under it (a task's folder cleaned up while its session goes on). On the owner's Mac that was 12 of 71 sessions, all 12 of them live.

**A hidden folder.** The person's own device lists, opens and types to a session in a hidden folder. The data plane's list and reads (rule 120), and the calls that are the person's own act on a session they name (`code_session_type` with `person`, `code_session_attach` with `session`, `code_session_name`, `code_session_title`, `code_session_release`, of origin `turn`), reach a session in any folder but the home folder's `Library` and, without Full Disk Access, the places macOS guards. The calls also never reach one in a folder that holds the home folder or a whole disk, nor, on Windows, outside the home folder. A session in the home folder itself is typed to as well, and carried on there when it has ended. Words your Sylo writes go by `code_session_type` too, without `person`: they reach what `code_session_send` reaches. Remote has to be on, and a folder the person chose and set to Deny still keeps its sessions from these calls. `code_session_read`, `code_session_send` and every other op keep rule 23's places out, as before.

**A folder that was removed.** The session is judged by the place its folder had: the links of the part of the path that is still there are followed, and the rest is as written. A link that leads nowhere is no place. This holds for every op of rule 62. Such a folder is not offered to start in (`code_folders`), and an ended session whose folder is gone is not carried on, as its program has nowhere to run.

**A torn record.** A registry record is the first JSON value of its file: the program can leave the end of a longer record after a shorter one, and the session then read as ended while it ran.
