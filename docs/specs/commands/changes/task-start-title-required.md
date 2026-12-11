# `sylo task start --title` is required, a browser task has `calc eval`, and `lab-typed` is not registered

- **PR:** #2323
- **Rules:** rule 100 changed in place (`--title` is required, `--open` included); the browser task's command line gains `calc eval`; no new action or flag, no wire change, no client protocol minor, no capability name

**Rule 100.** `sylo task start --title` is a required flag in its schema, `--open` included, so a start without it is refused `missing_flag` (`sylo task start needs --title.`) in every loop mode. A browser opened with `--open` is no longer titled by its site when no title is given. `--brief` stays "required, except with --open", with its refusal and hint. Every line a prompt shows for `sylo task start` already passes `--title`; the one lab skill line that did not now does.

**Browser task.** The command line of a browser task has `calc eval` (read), so the sum the shared prompts tell every run to use works there too, in place of an `unknown_namespace` the model walked into.

**`lab-typed`.** The mode (typed tools) is no longer in `REGISTERED_MODES`: no dev route setting or `LOOP_MODES` entry reaches it. Its code, its measure rail and `VB_MODE=lab-typed` in the vanilla bench stay for the next attempt (docs/architecture/loop-modes.md). The bench now counts calls the agent loop refused for their schema (`schema_invalid`, counted as shape refusals) and tables the refusal codes of each run.
