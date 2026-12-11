# A file found by its bare name under a session's folders

- **PR:** #4529
- **Rules:** 1111 added; the frame tables gain `remote_file_find` and `remote_file_found`; capability `remote_file_find` (`CAPS`), no new minor; deep-gated: no (a read the host judges as `code_file_read`)

A link in a Remote thread that names a file by its bare name (`notes.md`) opened "That file isn't there anymore" when the file was written by a shell command or by a helper session, since a device looked only in the session's folder and in the paths the thread's own tool rows hold. A device now asks `remote_file_find` (rule 1111) when the folder and every path of its own rows said `not_found`: exactly one of `run` and `session`, and a bare `name`. The server asks the host `code_file_find` (device-host rule 125) and answers `remote_file_found`: up to 8 absolute `paths` newest first, `more` and `cut`. The host walks the session's folders to a depth of 6 in a short time, skips hidden folders, `node_modules`, `.git`, `target` and `dist`, never follows a link, and drops any match a read would refuse. The device opens the newest path as any file and names the others in what it shows.

A host that does not list the op, or a connection that does not say the capability, leaves the device with the behaviour it had: no search, the same words.
