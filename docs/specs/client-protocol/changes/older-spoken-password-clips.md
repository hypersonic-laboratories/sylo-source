# Recordings kept before a spoken password's was dropped go too

- **PR:** (this PR)
- **Rules:** 536 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A voice message a password was said in has kept no clip since "A voice message a password was said in keeps no recording". The clips kept before that, beside messages whose words had the password cut out, stayed until the message or its thread was deleted. The server now removes them, once for each person's store, the first time it holds the keys: it opens the person's messages, and where the text carries the server's own mark for a password cut out, the message's clip goes. The message isn't changed and still names its clip, so a client that asks to play it is answered `not_found`, as for any clip the server doesn't hold, and shows it can't be played. A message from before passwords were cut out of the words has no mark, and keeps both.
