# Continue here on a session live in another program, and carrying on in place once it ends

- **PR:** #3687
- **Rules:** 844 amended in place; no wire change, no capability name beyond `remote_fork_live`, no minor; deep-gated

A session of the person's that is live in another program (Terminal, the Claude app) is read-only on the phone as before. The card now offers Continue here: it adds a pending copy at the top of the list, with the original's history and a live composer, and the copy's first send is the existing `remote_send { session, text, model }` path (a send to a session of another program that names a model forks it, rule 844), `model` being the one the session reports, or `"default"` when it reports none. A send that names no model never reaches a live session of another program.

The copy is cut at the original's last finished reply by the computer (change `host-continue-here`, device-host spec). The original keeps running where it is and stays in the list, read-only, while its copy exists; it is folded into the copy's row only once it has ended.

Once the computer's own answer to the list says the session no longer runs in another program (the `elsewhere` mark is gone from a list it answered) and the session has ended, the card needs no tap: the composer goes live on the same row, and the first send carries the session on in place where the computer lists `code_session_resume`, else as a copy as before. A pending copy whose first send finds the original already ended is carried on in place too, with no second copy. A copy that the computer refuses because the session added a folder it may not change says so in words; no new error code.
