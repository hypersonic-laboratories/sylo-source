# Uploads of several files through a page's own button, a drawn list's options named, a pane scrolled

- **PR:** #5793
- **Rules:** 131, and the `scroll` row of the browser actions' table, amended in place; `sylo browser select`'s `not_found` (change `eyes-and-hands`) gains a case

`sylo browser upload` takes `--ref` for the page's file field or for the button or area that opens its file picker (the browser-box spec, rule 142,
change `hard-widgets`), and `--doc`, `--file` and `--mac-file` each up to 20 times: the files go to the field together, documents first, then files of
Files, then the Mac's, each read only when the one before it has gone. Its result line names each file; a field that takes one file answers
`That field takes one file, so nothing was put in it.`, and a ref that opened no picker `That element is no file field, and pressing it opened no file
picker, so nothing was put in it.`, with hints that say what to use instead. A browser of an earlier minor is told to take one file at a time, and its
`wrong_kind` (it presses nothing) is told as an older browser that pressed nothing.
When the box says the node is no file field and would be pressed (`presses`), the press passes every gate a `click` of that node passes (the page the task
may not act on, the judge of rule 85 with all it refuses or holds, a submit over a field the task failed to fill), and the upload is sent again with `press`.

`sylo browser scroll` takes `--ref` and `--direction` together, to scroll the panel or list the element is in.

A `select` whose box answered `not_found` with `detail` `list_open` (a list it opened that has no option by that name) reads the page, takes the
options new since the look before (marked `*`; every option on the page when none is), shuts the list with the key `escape`, and answers `Nothing was
selected: the list it opened has no option by that name, or several start with it. It is shut again; its options:` (`It is still open, so look at the
page before anything else;` in place of `It is shut again;` when the box didn't take the key) and the names quoted, as many as fit in
4000 characters and how many more there were; the task selects one by its name.
