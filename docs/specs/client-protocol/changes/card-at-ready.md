# A page's card shows from the moment it is ready

- **PR:** #2857
- **Rules:** 432, 433 and 444 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A document a task writes used to show only under the task's next message after the write, so a page that was ready while the task kept working had no card until then. In a mode that says so, the document hangs under the task's opener (rule 172, the message that opened the reply the task was started in) as soon as it is ready, when the opener is known and carries fewer than four. The `artifact` frame for it names that `seq`, a message already sent, and so does every later change to it: the same document keeps the same card. The task's next message also carries the reference, keeping the opener's `seq`; it is not hung there, so a reload replays one card, on the opener. A task that wrote no words before it started has no opener and keeps the older rule.

A client hangs each reference on the message its `seq` names, from an `artifact` frame or a message alike, and draws none under a message its `seq` does not name. A client from before this change draws the card under the task's next message, from the reference that message carries, as it did; it never draws two, and never none. Nothing is added to the wire: the reference's `seq` and the `artifact` frame already existed, so there is no capability and no lowering. A server that sends every reference with the `seq` of the message it is in, as before, changes nothing for a client that hangs by `seq`.
