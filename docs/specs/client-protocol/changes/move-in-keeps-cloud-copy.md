# A move in deletes nothing in the cloud that the computer doesn't hold

- **PR:** #3327
- **Rules:** 960, 961, 995 and 997 amended in place (no new rule number, no wire change, no capability, no client protocol minor); with the home spec's 1.40
- **Deep-gated:** yes

A cloud Sylo that made no tail at the commit keeps its copy whole, and once the computer went on with the move's first package (`move_ack` `refused` `no_tail`, the home spec's rule 52) the relay wiped that copy, though what the cloud took after the first package was in it alone and no computer had confirmed holding it.
The relay now keeps it, no longer whole, with the time it stood. A move back passes over each package made before that time, which would bring back less, and takes a package made after it as before; with none, it takes the kept copy as the Sylo rather than start with nothing, and `home_back` carries that time as `from` with no `package`, so devices say the Sylo is back as it was then, and its steps say `taken` `other`. The cloud's own package of the move, which the backend may hold until the computer's cleanup deletes it, was never taken: it is its activation's, not the home's.
A cloud whose copy stayed whole, the computer never having taken the tail, imported nothing and left every routine without the deposit the home head had deleted with it, so each routine's next run failed before a device was asked: it now marks every routine as waiting on a device's `deposit` at once, as a move back that imports does.
