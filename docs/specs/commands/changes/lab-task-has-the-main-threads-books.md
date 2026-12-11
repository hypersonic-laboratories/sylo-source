# In lab a task has the main thread's books, and reminders and to-dos are the model's to set and remove

- **Rules:** 149, 167, 192, 195 and 372 (amended in place for the lab mode; no new rule number, action, flag or code; no wire change and no client protocol minor)

In the lab mode (no gates) a task is given what the main thread's turn is given, whoever started it, a routine's run, a reaction's and a Hub app's included, and a task that holds a browser keeps it.

- **Rule 167 (details).** A task keeps and changes the person's details as a turn does; with no gates nothing about what the work read from outside limits it. The refusal of a card number in `sylo details add` is in the handler and is as it was.
- **Rules 192 and 195 (to-dos and reminders).** Every task has a to-do list and reminders. Setting a reminder, adding an item, ticking and removing an item and cancelling a reminder read none of the person's words (the regex over them, the check of who asked) and need no turn of the person's own, in a turn, a follow-up or a task: the model's own write goes. Answers the desk gives on its own stay ("It is already set.", "It is already on your list.", full, unavailable) and so does the reminder desk's day size. Changing a reminder once outside content is in view still has one short read of the person's own words. Code's acts (`OwnActs`) still write what the person's words plainly ask first, so a write the model repeats meets "already".
- **Rule 149.** A write to a reminder or a to-do list is no longer one the check of who asked holds in lab.
- **Rule 372 (search).** The chat and the journal are read by every task in lab, a browser task and a task following a skill included, and sensitive notes by every task, not only one the person's own live turn started.
- **`sylo calc run`.** A task that holds a browser keeps it in lab.

The default mode is as it was.
