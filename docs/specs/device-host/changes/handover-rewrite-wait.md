# A session that continues is handed over again no more than every two hours

- **PR:** #4128
- **Rules:** 118.2 amended in place; no new rule number, op, code or capability; no client protocol minor (the frame and the server's answers are as they were).

A session whose digest the server took is handed over again, when it continues, only once two hours have passed since the taking (a quiet session of 30 minutes is not enough): its new turns wait in the transcript and go together in the one digest, which your Sylo uses to update the same item, so a session that keeps pausing and resuming costs one model call every two hours and not one for each pause. A session that ended is handed over at once, whatever the time since. The wait is on the host (`REWRITE_MS`): the frame carries no end marker, so the server cannot tell the two apart.
