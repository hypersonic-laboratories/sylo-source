# The Locked folder: a lock the person's devices hold

- **PR:** #3293
- **Rules:** capability `drive_locked` (`CAPS`), no new minor and no new rule number; the crypto objects spec (rules 303 to 307) says the keys, seals and statements
- **Deep-gated:** yes

Locked is a folder your Sylo cannot read. A locked item is a record of the kind `file` in scope `files` whose plaintext has a second form, `{v: 1, locked: {lock, kid, wrap, sealed}, size, sha256, pieces,
words?, thumb?, at}`, so the backend sees nothing new and no reader of a file's record reads it. `wrap` is the item key sealed to the lock's public key, `sealed` is the item's own record (its name, its
place and its details) and each piece, the words and the thumbnail are sealed under that item key inside the `files` envelope. The lock's secret never leaves the person's devices. The lock's public record is
a record of the kind `lock-info`, `{v: 1, lock, kid, lp, made}`, which says where an item may be put and nothing more.

With the capability `drive_locked`, from a full device (a browser is refused `invalid`), each answered by one `files_result` unless said:

- `lock_setup {opId, lock, kid, lp}` writes the lock's public record, once. `lock_delete {opId}` deletes every locked item and the lock (a new lock may then be made).
- `locked_list {requestId, after?}` is answered by one `locked_page {requestId, info?, items, next?, code?}`: the lock's public record and the outer form of each locked item (its id, `lock`, `kid`, `wrap`,
  `sealed`, the sealed size, the record's version and its time), so a device lists Locked and opens what it holds the secret for. Nothing in it names a file.
- `items_move {opId, items, locked: true, lockPut}` moves plain files into Locked. `lockPut` is a `lock-put` statement a full device's presence key signed after a fresh check, naming this lock, its key
  id and exactly these items (rules 305 and 306). Without it, or with one that does not verify, nothing moves (`invalid`). The object re-seals each file in place: new blobs, the locked record swapped in
  one transaction, the old blobs deleted after, so a crash leaves exactly one readable copy.
- `items_move {opId, items, to?, opens}` moves locked items out to the folder `to` (the top without it). `opens` is an opening (`lock-open`) whose work is the move's `opId`, with the item key of each item
  sealed to this object's activation; the object opens the inner layer, stores plain blobs and swaps the record. Without the release nothing moves.
- `locked_update {opId, id, sealed}` writes a locked item's next version with the inner record the device rewrote (a rename, a place inside Locked), unread. `items_delete {opId, items}` deletes
  locked items by id with no key.
- `lock_open {request, statement, releases}` answers a `lock_open_request {request, said?}` the object sent to every full device that speaks the capability: the person's check signed the opening, and the
  keys it releases live in the object for that one work only, until the work ends, the statement's end (ten minutes at most) or the object sleeps. `lock_open_declined {request}` is the person saying not now.
- `locked_make {opId, id, wrap, sealed, lockPut}` makes a folder inside Locked: `id` is a folder's id (`d` and 21 characters) drawn by the device, `wrap` the folder's item key sealed to the lock's public key, `sealed` its
  record (`name`, `parent`, `at`, `changed`) sealed under that key, and `lockPut` a `lock-put` statement naming exactly that id. The object writes a locked folder record, `{v: 1, locked: {lock, kid, wrap,
  sealed}, at}` (kind `folder`, size 0), unread. A folder moved in from the Drive comes in with its subtree as such records, each node's `name` and `parent` moved inside its `sealed`.
- `file_put` part 1 carries `locked {id, wrap, sealed, lockPut}` to upload straight into Locked: the device inner-seals the file (each piece sealed under the item key; every piece but the last exactly one piece
  long and the last padded to a step, 4 KiB times a power of two and at most a piece) and the object only outer-seals what it gets. `id` is the file's id, drawn by the device, which wraps the item key to it. The
  record is written last, after the statement is checked against `id`.
- The inner record a device seals (`sealed`) is read by the object only during a move out, with a released key. A file's carries, beside a file record's members, `plainSize` and `plainSha256` (of the bytes before the
  seal) and `parent` (a folder inside Locked, absent at Locked's top); a device that sealed the pieces itself adds `pieceIds`, the id each piece's blob context was bound to (it cannot know the blob ids the object
  draws), and `pieceBytes`, the plaintext bytes of each piece but the last (at most a piece), so each sealed piece is one stored piece long. A move out refuses an inner whose `pieceIds` or `pieceBytes` disagree with
  the outer record, whose size or digest is not the bytes', or whose words or thumbnail differ from the outer record's.
- The inner record of an item and of a folder is sealed under the version 1 context of its kind (`file` or `folder`), whatever version the object writes next, bound by the item key, the item's id, the lock and the key
  id: a device rewriting `sealed` (`locked_update`) need not know the next outer version, and a folder's inner seal cannot open as a file's or the reverse.
- A move out of a folder takes the nodes under it from the inner `parent` of every item the opening released. The object cannot read an item it holds no key for, so a folder comes out only when the opening released a key
  for every item in Locked; otherwise the move is refused `invalid` and nothing moves (no child is left locked beneath a folder that is gone). A name that clashes in the target gets " (2)", " (3)" as any move does, and a
  folder cannot come out to the top as Locked.
- `lock_put_request {request, items: [{id, name}]}` goes to every full device that speaks the capability when your Sylo asks to move 1 to 50 files or folders into Locked: the card is the app's words, with these names and
  their count. Nothing moves from it: the person's check signs a `lock-put` and the device then sends `items_move` with `locked` and the statement. Only work the person's own words started can raise it.
- Ten openings a day: past that a `lock_open_request` is not sent and the command says so. The keys of an opening are zeroed at the statement's end as well as at the work's end.
- A connection that did not say the capability is refused each frame as `unknown_frame`, a move with `locked`, `lockPut` or `opens` as `invalid_frame`, and is sent no `locked_page` or `lock_open_request`.
- Served on staging and locally only: production does not say the capability in `welcome.caps`.

## The password

A device with no biometric or passcode check can open Locked with a password: rule **1095**, below. Beside it the crypto objects spec (rules 305 and 307: the `lock-pw` statement, the request and the answer) and the key release spec (rules 73 to 75: the Worker's half). Deep-gated: yes (keys, the Worker's state, what leaves a device).

1095. **The password** (capability `drive_locked`, folded in from a separate capability). A device with no biometric or passcode check opens Locked with a password; a
     device with one sets, changes or removes it. The password and the hash made from it never travel: a device makes `h = Argon2id(NFC(password), salt)` in the core, seals it with a one-time
     public key to the key-release Worker's lock key (the generation `pw.generation` names, from the build's key set), and sends only that sealed request. Your Sylo relays it to the Worker
     and cannot open it or the answer; the Worker counts every try in its own object and answers sealed to the one-time key (the key release spec, rule 74).
     - The lock's public record (`locked_page.info`, for a connection that speaks the capability) gains `pw {generation, salt, wrap}` once a password is set: the salt (16 bytes), the wrap of
       the lock's secret (64 bytes, crypto objects rule 307) and the key-release generation it was made under, all base64url. A connection without the capability is sent the record without it.
     - `lock_pw_open {requestId, generation, request}` (`request`: 120 bytes, base64url: `h`, a one-time key and the time, sealed to the Worker's lock key) is a try, answered by one `lock_pw_result {requestId, outcome, ...}`: `ok` with `answer` (`t`, sealed
       to the request's one-time key, 80 bytes), `wrong` with `left` (tries before the Worker turns the password off) and, after the fifth, `seconds` of wait, `wait` with `seconds`, `off`, `not_set`, `stale` (the request was made more than five minutes from the Worker's clock, or was tried before: it counted for nothing and the device makes a new one, or tells the person its clock is off), or
       `refused` with a `code`. A try for a lock with no password in its record is `not_set` and is not asked of the Worker; a `generation` other than the record's is refused `invalid`.
       The lock named is always the object's own record's, never a frame's.
     - `lock_pw_state {requestId}` is answered by `lock_pw_result` with `outcome: "state"`: `set`, `seq` (the number a statement for the next change carries), `generation`, `off`, `seconds`.
     - `lock_pw_set {requestId, generation, statement, request}` sets or changes the password: `statement` is the `lock-pw` statement a full device's presence key signed after a fresh check
       (crypto objects rule 305), naming the request by its hash and its number `seq`; the answer is `lock_pw_result` with `outcome: "set"` and `answer`, with which the device wraps the lock's secret
       and sends `lock_pw_keep {opId, generation, salt, wrap}`, answered by one `files_result`: the object writes `pw` into the lock's record only when the Worker says it holds a password of that
       generation, so no wrap sits in the record for a password nobody tests.
     - `lock_pw_remove {opId, generation, statement}` removes it: the Worker takes the signed removal, then the wrap leaves the record. Answered by one `files_result`.
     - The Worker turns the password off after the twentieth wrong try since the last right one (waits of a minute after the fifth and an hour after the tenth): the object then drops `pw` from
       the record and answers `off`. Face ID or the passcode opens Locked as before, and a device with a check can set a password again. A forgotten password loses nothing: removing or
       resetting it needs only a device's fresh check, never the password.
     - From full devices only: a browser under a grant is refused (`invalid`), as for every frame of Locked. A device without biometrics keeps nothing of the lock between opens and asks the
       password each time (the client's rule; the object holds no state of an open). The minimum of 12 characters after normalization form C and the pinned list of common passwords are the
       client's check, `@sylo/protocol/client/lock-password`; the core refuses a password of fewer than 12 or more than 256 characters on its own.
     - Where the key-release Worker has no such route (a Sylo on a computer) a request is refused `not_here`; a Worker that cannot answer is `unavailable`.
     - A connection that did not say the capability is refused each frame as `unknown_frame` and is sent no `lock_pw_result`.
     - Served on staging and locally only: production does not say the capability in `welcome.caps`.

## The hello's names

A hello names at most 72 capabilities (it was 64: with `windows_host` the named capabilities filled the 64 places). The limit is `MAX_HELLO_CAPS`; a connection's settled names are kept as indices, so the attachment's 2 KiB still holds the 72 with the longest places.
