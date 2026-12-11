# A Remote list names the computers whose sessions it leaves out

- **PR:** #2954
- **Rules:** 844 amended in place (the `remote_sessions` `away`); capability `remote_list_away` (`CAPS`), no new minor and no new frame

A `remote_sessions` may carry `away`: an array of 1 to 8 objects `{ hostId, why }`, one for each linked computer whose own sessions are not in `sessions`, each computer once. `why` is `offline` when the computer is not connected, and `no_answer` when it is connected and did not list its sessions in time. A computer that is connected and answered, with no session or with some, is not named; nor is one that cannot list sessions at all.
`away` is absent when every linked computer's sessions came. It carries computer ids and a reason, nothing of any session.
A device that reads it keeps what it knew of an away computer's sessions instead of dropping them with the listing, and drops a session only when its own computer answered a list that does not name it.
A connection that does not say `remote_list_away` in its `hello` is sent the list without `away`, the rest as it was.
