# The host says a session is working only while its transcript is moving, and says when a send is only queued

- **PR:** #3209
- **Rules:** 63 (a session's state) and 64 (the send's answer) read as below; no new rule number, op, code or frame member, no client protocol minor
- **Deep-gated:** no

**Working.** The registry's `busy` outlives the turn it was written for (a program left at a prompt, one that died mid-turn). A live session whose registry says busy is `working` only while it has done something in the last 10 minutes (its transcript's last write, else the newest time the registry gives); a silent one is `waiting`. The `when last active` that `code_sessions` and the session lines already carry is that same time, so a Sylo reads both from the one row.

**A send to a session at work.** When the registry says the session is busy (even one past the 10 minutes above) and the program gives no receipt, the words are in its queue and not yet a turn (a long background command puts the turn boundary minutes away). The call then answers that the words are queued, not delivered, and keeps the key (change `host-send-once`) as queued: a repeat or a `check` of the key answers queued until the transcript has the words as the user turn the program writes for a message from a peer, and delivered from then on. The program's own queue log is not that turn. A session at rest answers as before: no receipt is delivered.

No frame changes: the answer is the call's result text (`Queued for the session <id>: ...`), which a Sylo reads as it reads the delivered and held sentences.
