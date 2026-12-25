# A run one sync leaves out still takes its steps and its end

- **PR:** #6423
- **Rules:** 154 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A sync can miss a run that is still going. A client then forgot the run at once and ignored every later `run_step`, `run_update` and `run_end` that named it, so a task's card kept spinning after its end had arrived and read as ended with no outcome. The client now keeps what it held of such a run until the next sync ends: it isn't listed meanwhile, a step or an update that names it lists it again, and its end is taken with its outcome. Nothing changes for the server.
