# A reminder's message keeps its place in the chat at its due time while no keys are held (lab)

- **PR:** #5462
- **Rules:** 878, 880 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A reminder that fell due with no keys held used to reach the chat only when keys next came, stamped with that later time and, past five minutes, a "(due ...)" suffix, and under a `seq` after whatever else had been written meanwhile. In the lab mode the alarm now keeps the message's place when it fires on time: a row of the main chat with the next `seq`, the due time and the message's fixed id, with no words and nothing sent. When keys come, the same message is sealed into that row, keeping its `seq` and its due time, and is sent as a new message with no "(due ...)" in it.

This is done only while the place is still the end of the chat: every row above it is itself a kept place and no erasure has a higher `seq`. Otherwise, and for every place still kept once what is owed has been tried with keys held, the place is deleted and the message is written as before. A client sees nothing new: a message at a `seq` it has not yet read, with its time the due time, sent when keys come. Nothing is added to the wire, so there is no capability and no lowering, and the other modes are unchanged.
