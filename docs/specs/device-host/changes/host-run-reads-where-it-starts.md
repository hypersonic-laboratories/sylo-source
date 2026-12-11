# A run Sylo started reads back wherever it could start

- **PR:** (this change)
- **Rules:** 45 and 116 amended in place; no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

With Remote on, `code_run` starts in any folder of the home folder with nothing chosen (rule 62), but reading the run back, `code_events` and `code_file_read` with `run`, still wanted a chosen folder around the run's folder and answered `outside_folders` otherwise.
There is no control left to choose a folder, so Sylo could start a run and then not read it.

A run's folder may now be read where it is a chosen folder with looking allowed in it (as before), or where Remote reaches a session's folder with none chosen: Remote is on, the folder is in the home folder or strictly inside `/private/tmp`, not broad and not protected, and no chosen folder around it keeps looking from being allowed (the innermost one decides).
It is the same reach that let the run start there and that reads the person's own sessions there, so it reaches nothing the start did not. A chosen folder set to Deny or Ask still answers `not_allowed`; with Remote off, a folder nobody chose, a protected place (under `~/Library`, say) and a broad folder stay `outside_folders`.
The box's code host is unchanged: its folder is chosen.
