# A send into a session that holds it is not told as delivered

- **PR:** #3359
- **Rules:** 64 amended in place (what a send into a session that skips its questions answers); no new rule number, op or code, and no client protocol minor or capability (a `detail` of the existing `not_allowed` refusal)

The program holds every message its inbox takes while the session skips its questions (`bypassPermissions`, `auto`): the sender asserts no permission class it can check, so the message waits for the person to approve it where the session runs. It sends its receipt for that hold only to the reply address the sender named, and the host names none, so the connection stays silent, and silence was read as delivered. A session another program drives (`claude -p` with a stream on its input, `entrypoint` `sdk-cli` in its registry record) has nothing to approve with: the held message lapses unseen.

- **Confirmed in the transcript.** For a session whose mode does not ask, the host looks for the words after the receipt window, as it already does for a session at work: a user turn of them is `Delivered`, a line of the program's queue is `Queued`, and neither is held.
- **Held, at a screen.** Answered as held (the same words as the program's own `held` receipt): the person approves it there, and the words then land under their key.
- **Held, driven.** For `code_session_type` (the person's own words), refused `not_allowed` with the detail `held`; for `code_session_send`, the result text says so. The key records it as blocked, so an ask again gets the same answer and nothing is written twice.
- **Any other blocked receipt** (`denied`, `expired`, `refused`, `dropped`) of `code_session_type` is refused `not_allowed` with the detail `declined`, instead of a done result the device could not tell from delivered.
- **A session that asks** is answered as before, byte for byte.
- **An older device** reads an unknown `detail` as the plain `not_allowed` refusal: Not sent, with Retry.

Vectors: none (no frame changes shape).
