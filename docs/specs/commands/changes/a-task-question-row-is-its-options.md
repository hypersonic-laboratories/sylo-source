# A task's question in lab shows the answers the task gave, and no others

- **PR:** #5535
- **Rules:** none amended and none new; no op, code, frame or capability, no client protocol minor; `sylo task ask`'s manual and lab's task words change; not deep-gated

In lab, a task's `sylo task ask` is one message in the task's own thread, its `--option` answers drawn as a row of buttons (`tapAsks`). Until now a question asked with no `--option` was given a Yes and No row whenever its words did not open with a question word or name a value (`asksYesOrNo` and `yesNoFor`, which read the question's words and guessed its language). A question that opened with what the task found ("I couldn't find the receipt. What did you pay, and which clinic is it?") got Yes and No under it, two answers that answer nothing.

Now the row is the task's `--option` answers and nothing else: a question asked with none has no row, and the person types the answer. The task chooses the shape: Yes and No in the person's words for a yes or no, the choices of a pick, or none for an answer only they can type. Lab's task words and the command's manual say so, and the manual's examples show all three. An answer too long for a button is still refused with how to give them.
