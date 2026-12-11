# A task names the message that opened the reply it was started in

- **PR:** #2335
- **Rules:** 172 amended in place; capability `reply_opener` (`CAPS`), no new minor
- **Deep-gated:** yes

`reply_tasks` named the turn that started a task, and a client joined the task's reply to the last row of that turn. A turn that takes a quick message into itself has several rows, so the join depended on whether the turn had ended: a task's reply could land under the wrong bubble, and after a relaunch it was drawn as its own row. The server now says the one thing the client needs: the message that opened the reply the task was started in.

With the capability `reply_opener`, `run_start` and `run_detail` carry `opener` (the `messageId` of that message, fixed when the run starts; absent when the turn had written no words since the person's newest message, and for a routine, an app, an import or a helper), and so does every `message` of your Sylo's that the run wrote, live, in a sync and in a `messages_page`. The server keeps it per message beside the turn name, content-free.
A connection that did not say `reply_opener` is sent all of them without `opener`. Since the fix of 2026-11-07 a client draws a task's message as a bubble of its own: two messages are two bubbles, and nothing joins them.
