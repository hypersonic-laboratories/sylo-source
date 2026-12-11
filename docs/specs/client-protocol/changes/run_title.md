# A task's title follows a correction of its subject

- **PR:** #2767
- **Rules:** the `run_update` member list amended in place (`title`); capability `run_title` (`CAPS`), no new minor and no new rule number; deep-gated

A task's title is the person's own words for the job, made when it starts. When what they tell the task later changes what the job is about (they correct a name), the task says
so with `sylo task title`, and the title the person sees follows. With the capability `run_title`:

- `run_update` may carry `title` (prose up to 200, as `run_start`'s title is): the task's title now. It is sent once, on the change, with the run's state as it stands; every
  later `run_start` and `run_detail` of the run carries it. It is dropped for a connection that did not say the capability, which keeps the title it holds.
- A client sets the run's title from it and changes nothing else it holds; a `run_update` without `title` leaves the title as it is.

The title is washed as every title is (one line, no emoji or Markdown, at most 80 characters) before it is kept, the one place being the run's own title function; only the task
itself can change it, never a page's words or a connector, and a task that is not working refuses. It carries no key, id or grant.
