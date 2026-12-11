# A hand-over that waits for a code says to type it in the chat

- **PR:** #pending
- **Rules:** 342 (amended in place; no new rule number, no wire change, no capability, no client protocol minor); deep-gated

The one line a browser task's hand-over writes in its chat (change `handover-line-says-where`) was worded from one fact, whether a request only a full device's Vault
answers waits on the task. A sign-in attempt that works counts as that, so a code the site texted to the person's phone, or one no inbox held, was told as "Approve it on
your phone or computer", though the person types that code in the chat (commands change `browser-signin-texted`, capability `signin_code_ask`). The server now words the line
by what the wait really is, read from the sign-in flow first (`codeAsk`) and then from the requests: for a code, "<site> sent you a code. Type it here and I'll carry on."; for
a Vault request, the line is unchanged; for anything else, Take control as before. A wait for a code is no Vault request, so the task's "Asked you to take control" step is
said for it as for any hand-over. The code they type is still taken by your Sylo before any run reads it and sealed to the request's fill key. When it is said, and how
often, is unchanged; the message is still an ordinary `message` frame. A wait the flow does not name yet (a check, no device) keeps today's words.
