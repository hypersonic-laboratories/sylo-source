# Turning a refused level on carries the refused work on

- **PR:** #5814
- **Rules:** none added; 291 and 798 amended in place; no capability, no new minor, no wire change

Before, when an action was refused `level_too_low` (the commands spec, rule 44) and the person turned the level on from the `allow-` card (rule 291), they had to
ask again. Now a `permissions_result` `changed` that turns that level on for an account of the app (rule 798) tells the chat the refusal was told in, as an
outcome, which namespaces' commands were refused and how long ago, and your Sylo runs again what the person asked, as it does when a command waited on the
person's phone (the commands spec, rule 45). A task that still runs when the level comes on runs its command again itself, and its chat is not told of it
then; if the task ends without that command having gone through while the level is still on, its chat is told at the task's end. A task the person stopped
leaves its refusals untold, then or later.
Nothing is told when nothing was refused for the app, when the level stays off, or once a command of the app went through at that level since; a refusal is
told once. It is kept in the object's memory alone, with no word of the person's, and a restart forgets it.
