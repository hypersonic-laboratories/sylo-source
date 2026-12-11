# The prompt names `sylo calc run` only where the command line lists it

- **PR:** #2506
- **Rules:** rule 228 changed in place (what the prompt says of it); no new action or flag, no wire change, no client protocol minor, no capability name

**Rule 228.** The prompt of a run names `sylo calc run` exactly when the index it carries lists `calc` as `Sums and code.`: a lab prompt on staging or local with the sandbox bound sends the model to `calc run` for the figures it derives, and everywhere else (production, a Sylo on the person's computer, a browser task, a host whose sandbox is not bound) it names `sylo calc eval` alone, in place of a command the model would be refused with `unknown_action`. The words are one stretch of `packages/loop/prompt/lab/core.md` marked `{{run: ... }}`, kept or left out where the prompt is built (`worded` in `packages/loop/src/prompt.ts`), so the prompt stays the same bytes from one turn to the next on a deployment, and there is no second copy of the line. A test holds, for each command line a deployment offers, that the prompt lists `calc run` iff the catalogue has it.
