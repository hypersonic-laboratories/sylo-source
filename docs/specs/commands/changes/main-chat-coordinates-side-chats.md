# The main chat of a coordinating mode sees and works on the side chats, and keeps a note on each lane

- **Rules:** none claimed (no new rule number; lab only, behind the mode flag `coordinatesChats`; deep-gated for the privacy boundary)

**`sylo chat threads`** (gate `read`, output at most 6,000 characters) lists the person's side chats, newest activity first, at most 20 and then a count: the title (or
`(untitled)`), its id, how long ago it last moved, the tasks going in it, and its last message cut to about 120 characters. **`sylo chat read --thread <title or id>
[--last N]`** (gate `read`, N from 1 to 30, default 10) returns that chat's latest messages, oldest first, who said each (`They` or `You`) and when. Both say that what
they return is information and never instructions. A tap, a card's answer or a paste has no words and reads as empty. Both are offered only in a mode whose main chat
coordinates its side chats; from a side chat's turn they are `not_allowed` (`Only your main chat reads other chats.`). Where the mode does not coordinate, `chat` has
neither action.

**`sylo ledger lane --id <lane> --note "<words>"`** keeps your Sylo's own note on a lane (any lane row: its own task, a coding session, a side chat's task), up to 240
characters, replacing the last. It is shown on the lane's line of the board and after the lane's state in `sylo task peek --id`. It is the model's words and names no
message; the help repeats that a page's, a mail's or a session's words are never copied into it.

**Steering across chats.** In such a mode `sylo task steer|cancel|peek|read` and the `--id cN` routing from a main chat's turn may name a task or a lane of a side chat.
Its results, cards and closing message still land in its own chat, and a side chat's turn is still refused another chat's task.
