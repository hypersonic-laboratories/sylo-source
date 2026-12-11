# The host holds no call for what its work read

- **PR:** #5556
- **Rules:** rule 26 (the outside-content rail, items 1, 2, 4, 7, 11, 12 and 13, and the parts of items 3, 5, 8 and 9 that were that rail's) and rule 36 step 9 retired; the result's `held` and `lifted` and the call's `readOutside` and `lift` retired from use; no new rule number, op, code or frame member, no client protocol minor

The host no longer answers a call `held` because its work read content from outside. It keeps no fact `readOutside`, no table of works that read, no 6-hour memory of one
and no lift: a send, a delete, a replace, a trash, a move, a script added to a vault, and a key, click or menu in a terminal or a script runner run as the person's policy
and settings say, whatever the work read. The money rail stays (a payment word always asks), and so do the origin checks: a `routine` or `outside` origin may not rename, end
or allow a coding session, and code runs only on a computer the person opted in.

On the wire nothing is removed, so an older or newer peer still works. A `host_call` that carries `readOutside` or `lift` is decoded and the member ignored; your Sylo sends
neither. A `host_result` from an older host that still holds says `held`, with an optional record and no `lifted`: your Sylo reads it as the refusal it is, tells the person in
the chat what it wanted to do, and offers no card and no lift.

The vectors that asserted a hold after a read (`readOutside` true, or a call carrying a lift) now assert the call runs with the Ask its other facts give, and the vector
cases for the lift are removed with the rule's item 13.

**Needs a desktop release to reach a Mac.**
