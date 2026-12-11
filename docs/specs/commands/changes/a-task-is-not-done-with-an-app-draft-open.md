# A task does not end done with an app draft open; the line after a message names the apps beside the skill line

- **PR:** #pending
- **Rules:** none changed; lab only (the loop mode that offers pod bundles)

A task that started an app draft (`sylo bundle draft --kind app`) and ended its work without installing it is sent back once for one more step to check and install it (or say plainly why not); if it still ends done, its final message begins with a code-written line that the app is not installed yet, so a page, a document or the words it wrote are never taken for the app. The create-an-app guide says the app is the bundle.
The line that names the person's installed apps (the named app, or the list of the apps they have) is its own line after a message or a brief, beside the skill line: a skill that matches never hides it, the mode's skill hint never drops it, and the task a message starts is given it for its brief as the turn was.
