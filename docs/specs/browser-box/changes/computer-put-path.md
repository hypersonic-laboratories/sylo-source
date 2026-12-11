# `computer_put` takes a path of folders as its name

- **PR:** #5954
- **Rules:** 164 (amended in place; no new rule number, no new minor, deep-gated)

`computer_put`'s `name` may be a path from `~/Sylo`: parts joined by `/`, none empty, `.`, `..` or a staged name (rule 207), at most 240 characters. The box makes the folders it names, and refuses (`failed`) a path that has a link where a folder should be, so a put never leaves `~/Sylo`. A put that names a stream (rule 204) still names one part of a path: `checkBoxArgs` refuses a path there. A box before this change refuses a name with a `/` as `invalid_args`, and the one command that sends such a name (`sylo computer write`) answers that this computer takes no file inside a folder yet (`no_paths`), never that it could not start: the computer is running, and the work goes on with a name without a folder or a folder made by `sylo computer exec`.
