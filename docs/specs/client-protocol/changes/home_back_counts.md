# A computer that left keeps its copy until the cloud has its Sylo back whole

- **PR:** #3077
- **Rules:** 958, 995, 996 and 997 amended in place; capability `home_back_counts` (`CAPS`), no new minor and no new rule number; the home spec's
  rules 13 and 67 (1.38) beside it
- **Deep-gated:** yes

A computer that moved its Sylo back to the cloud deleted its folder on any `home_back` its window passed on, or 24 hours after the head with no word
at all. `home_back` said only when the package it took was made: a cloud that imported nothing because the move's manifest couldn't be read for a
moment, that took an older package, or that set records aside or still had records to put back, told devices the same thing, and the computer's
copy, by then the only whole one, went.

On a connection that speaks `home_back_counts`, `home_back` also carries `package`, the id of the package the server imported (absent when it
started with nothing), and `left` and `aside`, how many records and blobs it still has to put back and has set aside (rule 997). The server sends it
again to each such connection when those change after the hold, keeps sending it while either is above 0, and counts its seven days from when both
are 0. The desktop app's window passes the word to its agent only when `package` is its own leave's and both are 0, and the agent checks it again;
nothing else deletes its copy (the home spec, rule 67). A connection that did not say `home_back_counts` (an older desktop app, which deletes its copy on any word) is sent `home_back`, with `from` and
`at` alone, only once both counts are 0 and the package imported is the move's own, the one the relay was told of; otherwise nothing. Such an
app's own 24-hour clock is beyond any word (the home spec, rule 67).

The server no longer takes a moment's failure for an answer: a manifest the backend doesn't give now keeps it waiting, and it takes neither an
older package nor nothing in its place; only `blob_not_found`, `not_in_intent` and `epoch_not_granted` pass a manifest over (rule 995). A record or
blob the backend refuses by its own code, or a blob whose package file is gone, is set aside rather than dropped; only `not_moved` and
`blob_exists` (the backend holds a newer one, or the person deleted it) leave like a taken one. What was set aside is tried again on a later
session, at most once an hour in an instance, and set aside again if refused again: nothing set aside is dropped (rule 996). While it holds, or while anything is left or set aside, it refuses `home_move_begin` with the new
code `putting_back` (rules 958 and 995), since those rows are its own and no package carries them; a held Sylo answers it at once instead of leaving
the window to wait out its half hour. A client that doesn't know the code shows the move as refused, as for any other.
