# A folder of a coding session, listed on the person's device

- **PR:** #3682
- **Rules:** 1101 added; 844 and 1045 amended in place and the `remote_*` frame tables gain `remote_folder_open` and `remote_folder`; capability `remote_folder_list` (`CAPS`), no new minor; deep-gated

A link in a Remote thread to a folder opened nothing: the app dropped a path that ends in `/`, and a path with no extension went to `remote_file`, which the host answers `not_a_file`. A device now asks for a folder with `remote_folder_open` (rule 1101): `requestId`, `hostId`, exactly one of `run` and `session`, and a `path` checked exactly as `remote_file`'s. The frame is not `remote_folder_list`: that name is the answer to `remote_folders`, the folders a run may start in, and `remote_folder_list` is the name of the capability only.

The server asks the host `code_folder_list` (the device-host spec, rule 123, change `host-folder-list`) with the same members, origin `turn` and `limit` 200, only when the host lists the op, and answers `remote_folder`: the `path` as asked, the folder's `name`, up to 200 `entries` (`name`, `kind` of `folder`, `file`, `link` or `guarded`, `size` and `mtime` where the host has them), `more` and `truncated`. It parses the host's lines strictly (a name with a `/` or a control character, a kind it does not know, a count that is not the lines is `failed`), reads no folder itself and keeps nothing. Every refusal is `remote_result` with the host's `code` and `detail`.

A connection that does not say `remote_folder_list` is refused `remote_folder_open` as `unknown_frame` and is never sent `remote_folder`; a companion takes the frame as a read on a connection that also said `remote_any_client`, as it takes `remote_file`. A device sends it only on a connection that named the capability and otherwise settles the ask at once; a host that does not list the op leaves the person with the old behaviour for a folder.

No log holds a path or a name: only the frame type, the count, `more` and the code.
