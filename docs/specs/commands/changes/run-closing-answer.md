# In lab, a task that fails after it has read something still tells the person what it found

- **PR:** the pull request that adds this file
- **Rules:** none amended; no new wire op, code or frame, no capability, no client protocol minor. Lab only (`TaskWay.compacts`, set by the mode that keeps its work): the default mode is byte for byte as before. Not deep-gated.

A task whose last model call fails after its findings are in used to end with the one line "Sorry, I got stuck on ... and had to stop", and whatever it had read was thrown away. In lab, a task that ends `failed` (not stopped, not caught standing by the watch, no model problem, no day or week limit) and whose own steps include at least one command result that came back whole now gets one closing call before any such line: no tools, its brief and the person's words to it in order, and the newest of its results trimmed to a fixed budget of 24k estimated tokens (one result is cut to 16k characters first), asked to write the answer from what was found and to say in one plain line what it could not finish. The call is given up after 45 seconds.

Its text is the task's result, said once in the conversation as any result is (a task that reports to the conversation reports it; the task ends done). Only when the call also fails, says nothing or runs out of time, or when the task read nothing, does the closing line go out as it did. A task that does not report to the conversation (a routine's run, an import, a browser opened for the person) is as before.

There is never more than one closing call per task in a process. A restart that lands during the call resumes the task from its last saved step, as any restart does.
