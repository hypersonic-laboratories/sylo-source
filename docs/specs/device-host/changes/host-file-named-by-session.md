# A file a session's own words name opens on the person's device, wherever it is

- **PR:** #2771
- **Rules:** 116 amended in place (a new item 1a, and items 1 and 2 pointing to it); no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

`code_file_read` (rule 116) handed out only a file inside the folders its run or session works in. A session of the person's own names files in a sibling folder
(`/Users/ana/notes/plan.md` beside `/Users/ana/app`), which then would not open on their device. The host now also hands out a file whose exact path appears,
as a whole path with no name character beside it, in a string of a line of the session's own transcript (the one `code_session_read` reads) or of the run's own
spool of output, looking through the last 16 MiB only. It is for the person's own device alone (a call of origin `turn`), read-only, and judged as every file of a
preview is: the real path of the file at the named path (a link at its last segment is refused, since it leads to a file nobody named), a folder the person set to
Deny stays closed, the credential deny rules and the key-material names refuse it however it is named (`.ssh`, `.aws`, `.gnupg`, `.kube`, `.config/gcloud`,
Keychains, `.docker/config.json`, every hidden folder and so the program's own `<pid>.<hash>.key` and settings, any `.env`, the host's own stores), the open file
is checked against what was judged, and the size, mask and `not_previewable` rules apply to it. A host without this change answers such a file `outside_folders`,
as before, so a device needs no negotiation: the new desktop release is what makes Remote's file links open.
