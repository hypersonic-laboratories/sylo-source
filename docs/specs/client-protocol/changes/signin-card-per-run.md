# One sign-in card per task, and a code typed in the chat

- **PR:** #2509
- **Rules:** 596 and 744 amended in place; no new rule, no new frame, no new minor
- **Deep-gated:** yes

A task's sign-in is one card for the person: a newer request of the task updates it in place and the server pushes once for it, naming the first request.
A tap on that push opens the card, or the task's open sign-in when the request it named was replaced; a tap that names nothing (an iOS alert) opens the chat that holds the newest open sign-in after the sync.
The chat's count of what waits counts a task's open sign-in once.
A message that is only a code, while a request for a code is open, is taken by your Sylo for that request before it is stored or read, sealed and filled as a code from mail is, and stored as "Sent your code to the <site> sign-in"; the code is in no message, log, frame, model context, intake or task brief.
