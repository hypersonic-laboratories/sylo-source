# Every message a turn wrote is named, in a sync and on a page

- **PR:** #2215
- **Rules:** 172 and 390 amended in place; capability `page_turns` (`CAPS`), no new minor
- **Deep-gated:** yes

A reply is the messages one turn wrote in a thread: the short line it opens with, and the words after its commands. A client never joins them (each message is a bubble of its own), but it may compare their `turn` (rule 172), so every message a turn wrote is named wherever a client reads it.
Until now a sync named only the latest 200, and a `messages_page` named none, so a message read on the way back through the history carried no name.
The server now keeps the name of every message a turn wrote for as long as the message is kept (one small entry for each, dropped with the message when it is deleted and with a side thread's messages when the thread is erased), and a message of your Sylo's in a `messages_page` carries `turn` when the connection's `hello` said `page_turns`.
A connection that did not say it is sent the page without the member, so an older client never meets a member it refuses.
A message stored before this shipped, older than the latest 200 a sync named, stays unnamed.
